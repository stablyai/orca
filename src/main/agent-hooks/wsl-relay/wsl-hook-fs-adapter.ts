// Adapt the guest fs bridge to SFTP so WSL can reuse SSH hook installers over the existing relay.
import type { SFTPWrapper } from 'ssh2'

import type { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import {
  buildManagedHookDetectionCommands,
  readManagedHookDetectionResult,
  type ManagedHookDetectionSettings
} from '../installation/managed-hook-detection-commands'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import {
  WSL_HOOK_FS_METHODS,
  type WslFsResult
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentHookConsentGranted } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'

export async function installWslGuestHooks(options: {
  mux: SshChannelMultiplexer
  guestHome: string
  codexHomePath: string | null
  distro: string
  installHooks: typeof installRemoteManagedAgentHooks
  /** Read live: a decline can land while guest detection runs. */
  settings: () => ManagedHookDetectionSettings
  warn: (message: string) => void
  onClaudeCompatibleInstallAttempt?: (agent: AgentHookInstallStatus['agent']) => void
  /** Canonical runtime-host installer for redirected Codex homes. */
  installCodex: (runtimeHomePath: string, distro: string) => Promise<AgentHookInstallStatus | null>
}): Promise<void> {
  const { mux, guestHome, codexHomePath, distro, installHooks, settings, warn, installCodex } =
    options
  let agents
  let claudeVersion: string | null = null
  try {
    const detected = readManagedHookDetectionResult(
      await mux.request('preflight.detectAgents', {
        commands: buildManagedHookDetectionCommands(settings(), 'linux')
      })
    )
    // Only agents the user agreed to; the guest's configs are theirs too.
    const current = settings()
    agents = detected.agents.filter((agent) => isAgentHookConsentGranted(current, agent))
    claudeVersion = detected.claudeVersion
  } catch (error) {
    warn(
      `[agent-hooks] WSL agent detection for '${distro}' failed: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    return
  }
  if (agents.length === 0) {
    return
  }
  if (agents.includes('codex') && codexHomePath) {
    try {
      const status = await installCodex(codexHomePath, distro)
      if (status?.state === 'error') {
        warn(
          `[agent-hooks] WSL Codex hook install for '${distro}' failed: ${status.detail ?? 'unknown error'}`
        )
      }
    } catch (error) {
      warn(
        `[agent-hooks] WSL Codex hook install for '${distro}' failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  // Redirected Codex homes use the canonical runtime writer; the relay adapter handles other agents.
  // Re-read: a decline can land while the Codex install above runs.
  const latest = settings()
  const remoteAgents = agents.filter(
    (agent) => agent !== 'codex' && isAgentHookConsentGranted(latest, agent)
  )
  const results = await installHooks(createWslHookSftpAdapter(mux), guestHome, {
    agents: remoteAgents,
    onClaudeCompatibleInstallAttempt: options.onClaudeCompatibleInstallAttempt,
    shouldContinue: (agent) => isAgentHookConsentGranted(settings(), agent),
    ...(claudeVersion ? { claudeVersion } : {})
  })
  const failed = results.filter((r) => r.state === 'error').length
  if (failed > 0) {
    warn(
      `[agent-hooks] WSL hook install for '${distro}': ${failed}/${results.length} agents failed`
    )
  }
}

/** Resolve the active file inside the guest's home so an atomic edit preserves dotfile symlinks. */
export async function resolveWslHookConfigPath(
  mux: SshChannelMultiplexer,
  path: string
): Promise<string | null> {
  const result = await mux.request(WSL_HOOK_FS_METHODS.resolve, { path })
  if (typeof result !== 'object' || !result) {
    throw new Error('Invalid WSL hook path response')
  }
  if ('ok' in result && result.ok === true && 'path' in result && typeof result.path === 'string') {
    return result.path
  }
  const errno = 'errno' in result && typeof result.errno === 'string' ? result.errno : undefined
  if (errno === 'ENOENT' || errno === 'ENOTDIR') {
    return null
  }
  throw toSftpError({
    errno,
    message: 'message' in result && typeof result.message === 'string' ? result.message : undefined
  })
}

type SftpCallback<T = void> = (err: Error | null, value?: T) => void

// Translate guest errno to ssh2 status codes for the shared installer error classifiers.
const ERRNO_TO_SFTP_CODE: Record<string, number> = {
  ENOENT: 2,
  ENOTDIR: 2,
  EACCES: 3,
  EEXIST: 4
}

function toSftpError(failure: { errno?: string; message?: string }): Error {
  const err = new Error(failure.message ?? 'wsl fs bridge failure') as Error & { code?: number }
  err.code = ERRNO_TO_SFTP_CODE[failure.errno ?? ''] ?? 5
  return err
}

export function createWslHookSftpAdapter(
  mux: SshChannelMultiplexer,
  expectedRename?: { path: string; target: string; contents: string }
): SFTPWrapper {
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
    stat(path: string, callback: SftpCallback<{ mode: number }>): void {
      call<{ mode: number }, { mode: number }>(
        WSL_HOOK_FS_METHODS.stat,
        { path },
        callback,
        (r) => ({
          mode: r.mode
        })
      )
    },
    // Guest POSIX rename supplies OpenSSH atomic overwrite semantics.
    ext_openssh_rename(src: string, dst: string, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.rename, { src, dst, expected: expectedRename }, callback)
    },
    rename(src: string, dst: string, callback: SftpCallback): void {
      callVoid(WSL_HOOK_FS_METHODS.rename, { src, dst, expected: expectedRename }, callback)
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
