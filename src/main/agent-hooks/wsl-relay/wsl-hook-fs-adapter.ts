// Adapt the guest fs bridge to SFTP so WSL can reuse SSH hook installers over the existing relay.
import type { SFTPWrapper, Stats } from 'ssh2'

import { polytokenLaunchRoots } from '../../polytoken/polytoken-launch-roots'
import { createWslPolytokenInstallGuard } from './wsl-polytoken-install-guard'
import type { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import {
  buildManagedHookDetectionCommands,
  readManagedHookDetectionResult,
  type ManagedHookDetectionSettings
} from '../installation/managed-hook-detection-commands'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import {
  WSL_HOOK_FS_METHODS,
  type WslFsResult,
  type WslFsStat
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type {
  WslHookAgentOutcome,
  WslHookInstallProps
} from '../../../shared/telemetry/schemas/telemetry-wsl-hook-install-schema'
import { errorMessage } from '../../../shared/errors/error-message'

const FAILURE_KINDS = new Set<WslHookAgentOutcome>(['parse', 'read', 'write', 'race', 'version'])

export async function installWslGuestHooks(options: {
  mux: SshChannelMultiplexer
  guestHome: string
  codexHomePath: string | null
  distro: string
  installHooks: typeof installRemoteManagedAgentHooks
  settings: ManagedHookDetectionSettings
  getSettings?: () => ManagedHookDetectionSettings
  onPolytokenCancelled?: () => void
  polytokenProfiles?: Set<string>
  onLaunchProfile?: (profile: string) => void
  warn: (message: string) => void
  /** Canonical runtime-host installer for redirected Codex homes. */
  installCodex: (runtimeHomePath: string, distro: string) => Promise<AgentHookInstallStatus | null>
  onOutcome?: (outcome: WslHookInstallProps) => void
}): Promise<void> {
  const { mux, guestHome, codexHomePath, distro, installHooks, settings, warn, installCodex } =
    options
  const polytoken = createWslPolytokenInstallGuard(options)
  const emit = (outcome: WslHookInstallProps) => {
    try {
      options.onOutcome?.(outcome)
    } catch {}
  }
  let detected
  try {
    detected = readManagedHookDetectionResult(
      await mux.request('preflight.detectAgents', {
        commands: buildManagedHookDetectionCommands(settings, 'linux').filter(({ id }) =>
          id === 'polytoken' ? polytoken.allowed : !options.onLaunchProfile
        ),
        ...(polytoken.allowed ? { polytokenConfigEnv: polytokenLaunchRoots(settings) } : {})
      })
    )
  } catch (error) {
    warn(`[agent-hooks] WSL agent detection for '${distro}' failed: ${errorMessage(error)}`)
    emit({
      result: 'failed',
      reason: mux.isDisposed() ? 'connection_lost' : 'detection_failed',
      installed_count: 0,
      failed_count: 0
    })
    return
  }
  const { claudeVersion, polytokenConfigDir } = detected
  const agents = options.onLaunchProfile
    ? detected.agents.filter((id) => id === 'polytoken')
    : detected.agents
  if (agents.length === 0) {
    return
  }
  const out: WslHookInstallProps = { result: 'installed', installed_count: 0, failed_count: 0 }
  const note = (agent: string, outcome: WslHookAgentOutcome, ok: boolean) => {
    out[ok ? 'installed_count' : 'failed_count'] = Math.min(
      out[ok ? 'installed_count' : 'failed_count'] + 1,
      1_000_000
    )
    if (agent === 'claude' || agent === 'antigravity' || agent === 'codex') {
      out[agent] = outcome
    }
  }
  const noteStatus = (s: AgentHookInstallStatus) => {
    if (s.state === 'skipped') {
      return
    }
    const o: WslHookAgentOutcome =
      s.state === 'installed' || s.state === 'partial' || s.state === 'not_installed'
        ? s.state
        : s.failureKind && FAILURE_KINDS.has(s.failureKind)
          ? s.failureKind
          : 'error_without_code'
    note(s.agent, o, s.state === 'installed')
  }
  const finalize = (reason?: 'installer_threw' | 'agent_failed'): WslHookInstallProps => {
    const res =
      !reason && out.failed_count === 0
        ? 'installed'
        : out.installed_count > 0
          ? 'partial'
          : 'failed'
    return { ...out, result: res, ...(reason ? { reason } : {}) }
  }
  if (agents.includes('codex') && codexHomePath) {
    try {
      const status = await installCodex(codexHomePath, distro)
      if (status?.state === 'error') {
        warn(
          `[agent-hooks] WSL Codex hook install for '${distro}' failed: ${status.detail ?? 'unknown error'}`
        )
      }
      if (status) {
        noteStatus(status)
      } else {
        note('codex', 'no_status', false)
      }
    } catch (error) {
      warn(`[agent-hooks] WSL Codex hook install for '${distro}' failed: ${errorMessage(error)}`)
      note('codex', 'error_without_code', false)
    }
  }
  // Redirected Codex homes use the canonical runtime writer; the relay adapter handles other agents.
  const remoteAgents = agents.filter(
    (agent) => agent !== 'codex' && (agent !== 'polytoken' || polytoken.canInstall())
  )
  const noteMissingRemoteAgents = (seen?: Set<string>) => {
    for (const a of remoteAgents) {
      if (!seen?.has(a)) {
        note(a, 'no_status', false)
      }
    }
  }
  let results: AgentHookInstallStatus[]
  try {
    results = await installHooks(createWslHookSftpAdapter(mux), guestHome, {
      agents: remoteAgents,
      ...(remoteAgents.includes('polytoken')
        ? { polytokenConfigDir, canInstallPolytoken: polytoken.canInstall }
        : {}),
      ...(claudeVersion ? { claudeVersion } : {}),
      spoolClaudeToolEvents: true
    })
  } catch (error) {
    noteMissingRemoteAgents()
    emit(finalize('installer_threw'))
    throw error
  }
  polytoken.finish(results)
  let failed = 0
  const seen = new Set<string>()
  for (const s of results) {
    seen.add(s.agent)
    if (s.state === 'error') {
      failed++
    }
    noteStatus(s)
  }
  noteMissingRemoteAgents(seen)
  if (failed > 0) {
    warn(
      `[agent-hooks] WSL hook install for '${distro}': ${failed}/${results.length} agents failed`
    )
  }
  if (out.installed_count + out.failed_count > 0) {
    emit(finalize(out.failed_count > 0 ? 'agent_failed' : undefined))
  }
}

type SftpCallback<T = void> = (err: Error | null, value?: T) => void
type WslHookStat = Pick<Stats, 'mode' | 'uid' | 'gid' | 'isDirectory' | 'isSymbolicLink'>

const POSIX_FILE_TYPE_MASK = 0o170000
const POSIX_DIRECTORY_TYPE = 0o040000
const POSIX_SYMLINK_TYPE = 0o120000

// Translate guest errno to ssh2 status codes for the shared installer error classifiers.
const ERRNO_TO_SFTP_CODE: Record<string, number> = {
  ENOENT: 2,
  ENOTDIR: 2,
  EACCES: 3,
  EPERM: 3,
  EROFS: 3,
  EEXIST: 4,
  EBUSY: 4
}

function toSftpError(failure: { errno?: string; message?: string }): Error {
  const err = new Error(failure.message ?? 'wsl fs bridge failure') as Error & { code?: number }
  err.code = ERRNO_TO_SFTP_CODE[failure.errno ?? ''] ?? 5
  return err
}

function toHookStat({ mode, uid, gid }: WslFsStat): WslHookStat {
  const type = mode & POSIX_FILE_TYPE_MASK
  return {
    mode,
    uid,
    gid,
    isDirectory: () => type === POSIX_DIRECTORY_TYPE,
    isSymbolicLink: () => type === POSIX_SYMLINK_TYPE
  }
}

export function createWslHookSftpAdapter(mux: SshChannelMultiplexer): SFTPWrapper {
  const call = <Wire extends object, Value>(
    method: string,
    params: Record<string, unknown>,
    callback: SftpCallback<Value>,
    pick: (result: { ok: true } & Wire) => Value
  ): void => {
    mux
      .request(method, params)
      .then((raw) => {
        const result = raw as WslFsResult<Wire>
        if (!result || typeof result !== 'object' || result.ok !== true) {
          callback(toSftpError((result ?? {}) as { errno?: string; message?: string }))
          return
        }
        callback(null, pick(result))
      })
      .catch((err) => callback(err instanceof Error ? err : new Error(String(err))))
  }
  const callVoid = (
    method: string,
    params: Record<string, unknown>,
    callback: SftpCallback
  ): void => {
    call<Record<string, never>, undefined>(method, params, callback, () => undefined)
  }

  const adapter = {
    async publishGuarded(src: string, dst: string, expected: string | null): Promise<boolean> {
      return new Promise((resolve, reject) => {
        call<{ published: boolean }, boolean>(
          WSL_HOOK_FS_METHODS.publishGuarded,
          { src, dst, expected },
          (error, published) => (error ? reject(error) : resolve(published === true)),
          (result) => result.published
        )
      })
    },
    readFile(path: string, _encoding: unknown, callback: SftpCallback<string>): void {
      call<{ content: string }, string>(
        WSL_HOOK_FS_METHODS.readFile,
        { path },
        callback,
        (r) => r.content
      )
    },
    writeFile(
      path: string,
      content: string,
      options: { mode?: number },
      callback: SftpCallback
    ): void {
      callVoid(WSL_HOOK_FS_METHODS.writeFile, { path, content, mode: options?.mode }, callback)
    },
    stat(path: string, callback: SftpCallback<WslHookStat>): void {
      call<WslFsStat, WslHookStat>(WSL_HOOK_FS_METHODS.stat, { path }, callback, toHookStat)
    },
    lstat(path: string, callback: SftpCallback<WslHookStat>): void {
      call<WslFsStat, WslHookStat>(WSL_HOOK_FS_METHODS.lstat, { path }, callback, toHookStat)
    },
    realpath(path: string, callback: SftpCallback<string>): void {
      call<{ path: string }, string>(
        WSL_HOOK_FS_METHODS.realpath,
        { path },
        callback,
        (r) => r.path
      )
    },
    // Guest POSIX rename supplies OpenSSH atomic overwrite semantics.
    ext_openssh_rename(src: string, dst: string, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.rename, { src, dst }, callback)
    },
    rename(src: string, dst: string, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.rename, { src, dst }, callback)
    },
    unlink(path: string, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.unlink, { path }, callback)
    },
    chmod(path: string, mode: number, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.chmod, { path, mode }, callback)
    },
    readdir(path: string, callback: SftpCallback<{ filename: string }[]>): void {
      call<{ entries: { filename: string }[] }, { filename: string }[]>(
        WSL_HOOK_FS_METHODS.readdir,
        { path },
        callback,
        (r) => r.entries
      )
    },
    mkdir(path: string, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.mkdir, { path }, callback)
    }
  }

  return adapter as unknown as SFTPWrapper
}
