// Orcad slots and vault readers share the content-addressed Node store and its GC lock.
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename } from 'node:path'
import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import { orcadNodeRuntimeExecutable } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { runUnderOrcadFence, type OrcadFence } from '../../activation/orcad-activation-fence-scope'
import { isLocalOrcadHostTarget, type OrcadHostTransport } from '../orcad-host-transport'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../../ssh/remote-exec/remote-exec-command'
import { uploadRemoteInstallDirectory } from '../upload/remote-install-transfers'
import { combineInstallSignals } from '../remote-install-transport'
import { explainRemoteInstallWriteFailure } from '../upload/remote-install-out-of-space'
import { stageNodeRuntimeArchive } from '../remote-node-runtime-host-download'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import { withRuntimeStoreLock, type HeldRuntimeStoreLock } from './remote-node-runtime-store-lock'
import { runWindowsScriptFile } from '../remote-windows-script-file'
import {
  assertRemoteNodeRuntimePromoted,
  assertRemoteNodeRuntimeStoreExecutable,
  assertWindowsHostCanInstallNodeRuntime,
  REMOTE_NODE_RUNTIME_READY
} from './orcad-remote-node-runtime-report'
import {
  windowsNodeRuntimeProbeCommand,
  windowsNodeRuntimePromoteScript,
  windowsNodeRuntimeStageCleanupCommand
} from './orcad-remote-node-runtime-windows'
import {
  createExecProbedStageCommand,
  nodeRuntimeStoreDir,
  posixNodeRuntimeExecutable,
  probeRemoteNodeRuntimeCommand,
  promoteRemoteNodeRuntimeCommand,
  recheckAndPromoteRemoteNodeRuntimeCommand,
  remoteNodeRuntimeDir,
  remoteNodeRuntimePresentCommand
} from './orcad-remote-node-runtime-commands'

export {
  createExecProbedStageCommand,
  nodeRuntimeStoreDir,
  posixNodeRuntimeExecutable,
  probeRemoteNodeRuntimeCommand,
  promoteRemoteNodeRuntimeCommand,
  recheckAndPromoteRemoteNodeRuntimeCommand,
  remoteNodeRuntimeDir,
  remoteNodeRuntimePresentCommand
}

// Slow storage and Windows Expand-Archive can take minutes to hash, extract and self-test.
export const NODE_RUNTIME_PROMOTE_TIMEOUT_MS = 300_000
export const RUNTIME_STORE_STAGE_PREFIX = '.stage-'

// The unpacked executable alone is larger than this.
const NODE_RUNTIME_MIN_FREE_BYTES = 100 * 1024 * 1024

// Dot-prefixed stages stay out of node-* listings.
function nodeRuntimeStageDir(host: RemoteHostPlatform, runtimeDir: string, token: string): string {
  return joinRemotePath(
    host,
    remoteDirname(runtimeDir, host),
    `${RUNTIME_STORE_STAGE_PREFIX}${basename(runtimeDir)}-${token}`
  )
}

/** Promote a host-readable archive and clean up its stage even on failure. */
export function installNodeRuntimeFromHostArchiveCommand(
  host: RemoteHostPlatform,
  args: { runtimeDir: string; archive: string; target: NodeRuntimeTarget; token: string }
): string {
  const stageDir = nodeRuntimeStageDir(host, args.runtimeDir, args.token)
  const stage = quotePosixShell(stageDir)
  const promote = promoteRemoteNodeRuntimeCommand(host, { ...args, stageDir })
  const copy = `cp -- "$1" ${quotePosixShell(joinRemotePath(host, stageDir, args.archive))}`
  // Subshell: promote's `exit 1` must still reach the stage cleanup.
  return `(umask 077 && mkdir -p ${stage} && ${copy} && ${promote}); status=$?; rm -rf ${stage}; exit $status`
}

type RemoteRuntimeStep = <T>(operation: () => Promise<T>) => Promise<T>

const runDirectly: RemoteRuntimeStep = (operation) => operation()

type EnsuredRemoteNodeRuntime = {
  executable: string
  transfer: 'cached' | 'uploaded' | 'host-downloaded'
}

export async function ensureRemoteOrcadNodeRuntime(options: {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  slotDir: string
  target: NodeRuntimeTarget
  archivePath: () => Promise<string>
  onHostNodeDownloadEnd?: () => void
  /** Name the offline archive location when every download fails. */
  offlineArchivePath?: string
  /** Per-source connect budget for the host's own download fallback. */
  hostConnectTimeoutSeconds?: number
  /** Local verified-tarball Node binary to promote under the store lock without downloading. */
  bundledNodeExecutablePath?: string
  /** Cross-version candidate Node SHA-256 and version from the verified server tarball. */
  expectedNodeSha256?: string
  expectedNodeVersion?: string
  /** POSIX only: fails instead of replacing whatever is in the program's place. */
  keepPresentNode?: boolean
  /** POSIX only, see `InstallOrcadBundleOptions`. */
  startFence?: OrcadFence
  signal?: AbortSignal
  /** Distinguish unconfirmed host round trips from local failures. */
  remoteStep?: RemoteRuntimeStep
  /** Override the first POSIX probe; the under-lock recheck still hashes. */
  posixProbeCommand?: typeof probeRemoteNodeRuntimeCommand
}): Promise<EnsuredRemoteNodeRuntime> {
  const { conn, host, target } = options
  const signal = combineInstallSignals(conn.operationSignal, options.signal)
  const remoteStep = options.remoteStep ?? runDirectly
  const windows = isWindowsRemoteHost(host)
  if (
    (options.bundledNodeExecutablePath !== undefined ||
      options.expectedNodeSha256 !== undefined ||
      options.expectedNodeVersion !== undefined) &&
    (windows ||
      !isLocalOrcadHostTarget(conn.getTarget()) ||
      !options.bundledNodeExecutablePath ||
      !options.expectedNodeSha256 ||
      !options.expectedNodeVersion)
  ) {
    throw new Error('Promoting bundled Node requires a local executable, SHA-256 and version.')
  }
  // Windows commands already include powershell.exe.
  const exec = (command: string, execOptions: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    remoteStep(() => execCommand(conn, command, { ...execOptions, wrapCommand: !windows }))
  const runtimeDir = remoteNodeRuntimeDir(host, options.slotDir, target, options.expectedNodeSha256)
  const executable = joinRemotePath(
    host,
    runtimeDir,
    ...orcadNodeRuntimeExecutable(target).split('/')
  )
  const token = randomBytes(8).toString('hex')
  const stageDir = nodeRuntimeStageDir(host, runtimeDir, token)
  const posixProbe = options.bundledNodeExecutablePath
    ? probeRemoteNodeRuntimeCommand
    : (options.posixProbeCommand ?? probeRemoteNodeRuntimeCommand)
  // Stage during the Windows probe to avoid another powershell.exe spawn.
  const probe = await exec(
    windows
      ? windowsNodeRuntimeProbeCommand(runtimeDir, target, stageDir)
      : posixProbe(
          host,
          runtimeDir,
          target,
          options.expectedNodeSha256,
          options.expectedNodeVersion
        ),
    { signal, timeoutMs: NODE_RUNTIME_PROMOTE_TIMEOUT_MS }
  )
  if (probe.trim() === REMOTE_NODE_RUNTIME_READY) {
    return { executable, transfer: 'cached' }
  }
  if (windows) {
    assertWindowsHostCanInstallNodeRuntime(probe)
  }
  const cleanupStage = windows
    ? windowsNodeRuntimeStageCleanupCommand(stageDir)
    : `rm -rf ${quotePosixShell(stageDir)}`
  let localStage: string | undefined
  let stageUnconfirmed = false
  let hostRemovedStage = false
  try {
    // Reject noexec stores before archive acquisition can trigger a download.
    if (!windows) {
      assertRemoteNodeRuntimeStoreExecutable(
        await exec(createExecProbedStageCommand(host, stageDir), { signal }),
        remoteDirname(runtimeDir, host)
      )
    }
    const archive = options.bundledNodeExecutablePath
      ? ''
      : (
          await stageNodeRuntimeArchive({
            ...options,
            signal,
            exec,
            stageDir,
            upload: (dir) =>
              remoteStep(() => uploadRemoteInstallDirectory(conn, dir, stageDir, host, { signal })),
            onLocalStage: (dir) => (localStage = dir)
          })
        ).archive
    let promoteRan = false
    const promoteExec = { signal, timeoutMs: NODE_RUNTIME_PROMOTE_TIMEOUT_MS }
    const runLocked = (command: string): Promise<string> =>
      execCommand(conn, command, { ...promoteExec, wrapCommand: !windows })
    // A sibling may have published this pin during our upload.
    const recheckAndPromote = async (held: HeldRuntimeStoreLock): Promise<string> => {
      if (!windows) {
        const promote = recheckAndPromoteRemoteNodeRuntimeCommand(host, {
          stageDir,
          archive,
          runtimeDir,
          target,
          token,
          bundledExecutablePath: options.bundledNodeExecutablePath,
          expectedExecutableSha256: options.expectedNodeSha256,
          expectedNodeVersion: options.expectedNodeVersion,
          keepPresent: options.keepPresentNode
        })
        return runUnderOrcadFence(options.startFence, promote, (command) =>
          runLocked(held.releasedByHostOnExit(command))
        )
      }
      if (
        (await runLocked(probeRemoteNodeRuntimeCommand(host, runtimeDir, target))).trim() ===
        REMOTE_NODE_RUNTIME_READY
      ) {
        return REMOTE_NODE_RUNTIME_READY
      }
      promoteRan = true
      const promote = windowsNodeRuntimePromoteScript({ stageDir, archive, runtimeDir, target })
      return runWindowsScriptFile(conn, host, promote, stageDir, promoteExec)
    }
    const promoted = await remoteStep(() =>
      withRuntimeStoreLock(conn, host, remoteDirname(runtimeDir, host), recheckAndPromote, signal)
    )
    // Windows promotion removes its stage; avoid another powershell.exe spawn.
    hostRemovedStage = windows && promoteRan
    assertRemoteNodeRuntimePromoted(promoted)
    return {
      executable,
      transfer: localStage || options.bundledNodeExecutablePath ? 'uploaded' : 'host-downloaded'
    }
  } catch (error) {
    stageUnconfirmed = isUnconfirmedSshCommandTermination(error)
    throw await explainRemoteInstallWriteFailure(
      conn,
      host,
      runtimeDir,
      async () => NODE_RUNTIME_MIN_FREE_BYTES,
      error,
      signal
    )
  } finally {
    if (localStage) {
      await rm(localStage, { recursive: true, force: true }).catch(() => {})
    }
    // A transfer that may still be writing keeps its stage; loss of contact is not an exit.
    if (!stageUnconfirmed && !hostRemovedStage) {
      await remoteStep(() =>
        execCommand(conn.cleanupTransport ?? conn, cleanupStage, { wrapCommand: !windows })
      ).catch(() => {})
    }
  }
}
