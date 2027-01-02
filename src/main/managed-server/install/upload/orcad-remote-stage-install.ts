/** Stage remote POSIX orcad uploads in a per-attempt subdirectory before atomically promoting them into the slot. */
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  makeExecStdinWriteFileCommand,
  EXEC_STDIN_WRITE_DONE
} from '../../../ssh/file-transfer/ssh-exec-stdin-file-transfer'
import { probeRemoteInstallCompleteCommand } from './remote-install-completeness-command'
import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../../ssh/remote-exec/remote-exec-command'
import {
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import {
  OrcadFenceLostError,
  runUnderOrcadFence,
  type OrcadFence
} from '../../activation/orcad-activation-fence-scope'
import type { OrcadHostTransport } from '../orcad-host-transport'
import {
  executablePermissionsCommand,
  verifyLocalInstallArtifacts
} from './orcad-install-artifacts'
import {
  OrcadInstallHolderLostError,
  OrcadInstallTakenOverError,
  prepareRemoteStageCommand,
  promoteStagedRemoteInstallCommand,
  REMOTE_STAGE_PREFIX,
  STAGE_MUTEX_BUSY_EXIT_CODE
} from './orcad-remote-stage-commands'
import { uploadPackedOrcadSlot, type PackedSlotSource } from './orcad-packed-slot-upload'
import { REMOTE_INSTALL_TIMEOUT_MS } from '../remote-deploy-timing'
import type { InstallLockOwnerFile } from '../install-lock/remote-install-lock-commands'
import { ORCAD_INSTALL_MODEL, type RemoteInstallModel } from '../remote-install-model'
import { explainRemoteInstallWriteFailure, localTreeBytes } from './remote-install-out-of-space'
import { uploadRemoteInstallDirectory, writeRemoteInstallFile } from './remote-install-transfers'
import {
  listNewestOtherSlotStatement,
  parseNewestOtherSlot,
  uploadReusingInstalledSlot
} from './orcad-remote-unchanged-files'
import { finalizeInstall } from '../remote-versioned-install'

export { OrcadInstallHolderLostError, OrcadInstallTakenOverError }

const STAGE_MUTEX_POLL_MS = 1_000
// Exceed the 120s stale window of `.install-lock.steal.*` so a killed remote shell never blocks retries.
const STAGE_MUTEX_WAIT_MS = 135_000

async function execWithStealMutexRetry(
  conn: OrcadHostTransport,
  command: string,
  signal?: AbortSignal,
  startFence?: OrcadFence
): Promise<string> {
  const deadline = Date.now() + STAGE_MUTEX_WAIT_MS
  while (true) {
    try {
      return await runUnderOrcadFence(startFence, command, (line) =>
        execCommand(conn, line, { signal, timeoutMs: REMOTE_INSTALL_TIMEOUT_MS })
      )
    } catch (error) {
      if (
        !isSshCommandExitError(error) ||
        error.exitCode !== STAGE_MUTEX_BUSY_EXIT_CODE ||
        Date.now() >= deadline
      ) {
        throw error
      }
      await waitStageMutexPoll(signal)
    }
  }
}

function waitStageMutexPoll(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, STAGE_MUTEX_POLL_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
    }
  })
}

type PublishOptions = {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  localOrcadDir: string
  packed?: PackedSlotSource
  remoteDir: string
  target: NodeRuntimeTarget
  installModel: RemoteInstallModel
  fullVersion: string
  owner: InstallLockOwnerFile
  isStandaloneSlot: boolean
  skipExecutableChmod?: boolean
  startFence?: OrcadFence
  /** Shared with the caller, whose lock release depends on it. */
  promotion: { started: boolean }
  signal?: AbortSignal
}

export async function publishRemoteOrcadInstall(options: PublishOptions): Promise<void> {
  if (options.host.os === 'win32') {
    await uploadRemoteInstallDirectory(
      options.conn,
      options.localOrcadDir,
      options.remoteDir,
      options.host,
      { signal: options.signal }
    )
    await writeRemoteInstallFile(
      options.conn,
      options.host,
      joinRemotePath(options.host, options.remoteDir, ORCAD_INSTALL_MODEL.versionFilename),
      options.fullVersion,
      { signal: options.signal }
    )
    await finalizeInstall(options.conn, options.remoteDir, options.host, {
      signal: options.signal,
      releaseLock: false
    })
    return
  }
  await publishStagedRemotePosixInstall(options)
}

async function finalizeStagedPayload(options: PublishOptions, payload: string): Promise<void> {
  const { conn, host, installModel, signal } = options
  if (conn.usesSystemSshTransport?.()) {
    const version = Buffer.from(options.fullVersion)
    // Keep verification before promotion so any failure still discards only the private stage.
    const command = [
      `cd ${quotePosixShell(payload)} || exit 1`,
      ...(options.skipExecutableChmod
        ? []
        : [
            `( ${executablePermissionsCommand(host, '.', options.target, options.isStandaloneSlot)} ) || exit 1`
          ]),
      makeExecStdinWriteFileCommand(ORCAD_INSTALL_MODEL.versionFilename, version.length, {
        token: randomUUID()
      }),
      probeRemoteInstallCompleteCommand(host, '.', [
        ...installModel.requiredArtifacts(host),
        ORCAD_INSTALL_MODEL.versionFilename
      ])
    ].join('; ')
    const result = await execCommand(conn, command, {
      signal,
      stdin: Readable.from([version]),
      timeoutMs: REMOTE_INSTALL_TIMEOUT_MS
    })
    if (result.trim() !== `${EXEC_STDIN_WRITE_DONE}\nOK`) {
      throw new Error(
        `The installed Orca bundle at ${payload} is missing required artifacts or its version write was not confirmed.`
      )
    }
    return
  }
  if (!options.skipExecutableChmod) {
    await execCommand(
      conn,
      executablePermissionsCommand(host, payload, options.target, options.isStandaloneSlot),
      { wrapCommand: host.commandDialect !== 'powershell', signal }
    )
  }
  await writeRemoteInstallFile(
    conn,
    host,
    joinRemotePath(host, payload, ORCAD_INSTALL_MODEL.versionFilename),
    options.fullVersion,
    { signal }
  )
  await verifyLocalInstallArtifacts(conn, host, payload, installModel, signal)
}

async function publishStagedRemotePosixInstall(options: PublishOptions): Promise<void> {
  const { conn, host, remoteDir, installModel, owner, signal, startFence, promotion } = options
  const stageName = `${REMOTE_STAGE_PREFIX}${owner.token}`
  const stageDir = joinRemotePath(host, remoteDir, stageName)
  const escapedStage = quotePosixShell(stageDir)
  let stageCreated = false
  let promoted = false
  let unconfirmed = false
  try {
    const prepare = prepareRemoteStageCommand(
      remoteDir,
      stageName,
      installModel.installCompleteFilename,
      owner
    )
    // WSL payloads never cross a network, and macOS hosts keep the plain upload.
    const mayReuse = host.os === 'linux' && !conn.uploadPrivatePayload && !options.packed
    const prepared = await execWithStealMutexRetry(
      conn,
      mayReuse ? `${prepare}; ${listNewestOtherSlotStatement(remoteDir)}` : prepare,
      signal,
      startFence
    )
    stageCreated = true
    const payload = conn.uploadPrivatePayload ? joinRemotePath(host, stageDir, 'payload') : stageDir
    const { packed } = options
    const upload = (localDir: string): Promise<void> =>
      packed
        ? uploadPackedOrcadSlot({ conn, host, source: packed, stageDir: payload, signal })
        : conn.uploadPrivatePayload
          ? conn.uploadPrivatePayload(localDir, payload, signal).catch(async (error: unknown) => {
              throw await explainRemoteInstallWriteFailure(
                conn,
                host,
                payload,
                () => localTreeBytes(localDir),
                error,
                signal
              )
            })
          : uploadRemoteInstallDirectory(conn, localDir, payload, host, { signal })
    const installedSlot = mayReuse ? parseNewestOtherSlot(prepared) : null
    await (installedSlot
      ? uploadReusingInstalledSlot({
          conn,
          localDir: options.localOrcadDir,
          slot: installedSlot,
          slotDir: joinRemotePath(host, remoteDirname(remoteDir, host), installedSlot.name),
          stageDir: payload,
          upload,
          signal
        })
      : upload(options.localOrcadDir))
    await finalizeStagedPayload(options, payload)
    promotion.started = true
    await execWithStealMutexRetry(
      conn,
      promoteStagedRemoteInstallCommand(
        remoteDir,
        stageName,
        installModel.installCompleteFilename,
        owner,
        conn.uploadPrivatePayload ? payload : undefined
      ),
      signal,
      startFence
    )
    promoted = true
  } catch (error) {
    unconfirmed = isUnconfirmedSshCommandTermination(error)
    if (error instanceof OrcadFenceLostError) {
      // The refusal came before the promotion's first change.
      promotion.started = false
    }
    throw error
  } finally {
    // Only remove stageDir when promotion never started; once promotion begins, stageDir may hold `.prev-*` rollback backups.
    if (stageCreated && !promotion.started && !promoted && !unconfirmed) {
      await execCommand(
        conn,
        `if [ ! -L ${escapedStage} ]; then chmod -R u+w ${escapedStage} 2>/dev/null || true; fi; rm -rf -- ${escapedStage}`,
        { wrapCommand: true }
      ).catch(() => {})
    }
  }
}
