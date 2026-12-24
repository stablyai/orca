// Adapt the guest fs bridge to SFTP so WSL can reuse SSH hook installers over the existing relay.
import type { SFTPWrapper, Stats } from 'ssh2'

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
} from '../../../shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import { errorMessage } from '../../../shared/errors/error-message'

const FAILURE_KINDS = new Set<WslHookAgentOutcome>(['parse', 'read', 'write', 'race', 'version'])

export function createWslHookInstallTracker(
  normalizeKey: (distro: string) => string,
  emit: () => ((outcome: WslHookInstallProps) => void) | undefined
) {
  const claimed = new Set<string>()
  const report = (distro: string, outcome: WslHookInstallProps): void => {
    const key = normalizeKey(distro)
    if (key && !claimed.has(key)) {
      claimed.add(key)
      emit()?.(outcome)
    }
  }
  return {
    report,
    fail: (
      distro: string,
      reason: 'bundle_missing' | 'no_node' | 'relay_start' | 'connection_lost'
    ) => report(distro, { result: 'failed', reason, installed_count: 0, failed_count: 0 })
  }
}

export async function installWslGuestHooks(options: {
  mux: SshChannelMultiplexer
  guestHome: string
  codexHomePath: string | null
  distro: string
  installHooks: typeof installRemoteManagedAgentHooks
  settings: ManagedHookDetectionSettings
  warn: (message: string) => void
  /** Canonical runtime-host installer for redirected Codex homes. */
  installCodex: (runtimeHomePath: string, distro: string) => Promise<AgentHookInstallStatus | null>
}): Promise<WslHookInstallProps | null> {
  const { mux, guestHome, codexHomePath, distro, installHooks, settings, warn, installCodex } =
    options
  let agents
  let claudeVersion: string | null = null
  try {
    const detected = readManagedHookDetectionResult(
      await mux.request('preflight.detectAgents', {
        commands: buildManagedHookDetectionCommands(settings, 'linux')
      })
    )
    agents = detected.agents
    claudeVersion = detected.claudeVersion
  } catch (error) {
    warn(`[agent-hooks] WSL agent detection for '${distro}' failed: ${errorMessage(error)}`)
    const reason = mux.isDisposed() ? 'connection_lost' : 'detection_failed'
    return { result: 'failed', reason, installed_count: 0, failed_count: 0 }
  }
  if (agents.length === 0) {
    return null
  }
  const out: WslHookInstallProps = { result: 'installed', installed_count: 0, failed_count: 0 }
  const note = (agent: string, outcome: WslHookAgentOutcome, ok: boolean) => {
    const key = ok ? 'installed_count' : 'failed_count'
    out[key] = Math.min(out[key] + 1, 1_000_000)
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
    const ok = !reason && out.failed_count === 0
    out.result = ok ? 'installed' : out.installed_count > 0 ? 'partial' : 'failed'
    if (reason) {
      out.reason = reason
    }
    return out
  }
  if (agents.includes('codex') && codexHomePath) {
    try {
      const status = await installCodex(codexHomePath, distro)
      if (!status) {
        note('codex', 'no_status', false)
      } else {
        if (status.state === 'error') {
          warn(
            `[agent-hooks] WSL Codex hook install for '${distro}' failed: ${status.detail ?? 'unknown error'}`
          )
        }
        noteStatus(status)
      }
    } catch (error) {
      warn(`[agent-hooks] WSL Codex hook install for '${distro}' failed: ${errorMessage(error)}`)
      note('codex', 'error_without_code', false)
    }
  }
  const remoteAgents = agents.filter((agent) => agent !== 'codex')
  if (remoteAgents.length > 0) {
    try {
      const results = await installHooks(createWslHookSftpAdapter(mux), guestHome, {
        agents: remoteAgents,
        ...(claudeVersion ? { claudeVersion } : {}),
        spoolClaudeToolEvents: true
      })
      const seen = new Set(results.map((s) => s.agent))
      results.forEach(noteStatus)
      for (const a of ['claude', 'antigravity'] as const) {
        if (remoteAgents.includes(a) && !seen.has(a)) {
          note(a, 'no_status', false)
        }
      }
      const failed = results.filter((r) => r.state === 'error').length
      if (failed > 0) {
        warn(
          `[agent-hooks] WSL hook install for '${distro}': ${failed}/${results.length} agents failed`
        )
      }
    } catch (error) {
      warn(`[agent-hooks] WSL hook installer for '${distro}' threw: ${errorMessage(error)}`)
      return finalize('installer_threw')
    }
  }
  return out.installed_count + out.failed_count === 0
    ? null
    : finalize(out.failed_count > 0 ? 'agent_failed' : undefined)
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
