import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import type { WslUncPathInfo } from '../../../shared/file-access/wsl-paths'
import { runCodexAppServerSession } from '../../codex/app-server/codex-app-server-session'
import { readRecord, readString } from '../../codex/app-server/codex-item-field-readers'
import {
  CODEX_DISABLE_PLUGINS_ARGS,
  CODEX_FILE_AUTH_STORE_ARGS
} from '../../codex-cli/codex-read-only-app-server-args'
import { isSpawnEnoent, isWindowsOnlyAgentCommand } from '../../codex-cli/windows-only-agent-cli'
import { buildWslCodexAppServerArgs } from '../../codex-cli/wsl-codex-command'
import {
  providerExecutableMissing,
  providerLaunchFolderMissing
} from '../../provider-process/provider-executable-missing'
import { isCodexLoginAuthUrl } from './codex-login-auth-url'
import { codexLoginSpawnError } from './codex-login-spawn-error'
import type { LoginCancellation } from './codex-login-types'
import { hasOAuthDenialText } from '../../telemetry/account-sign-in-telemetry'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

// The app server returns the browser URL to its client. The login CLI can open it even with BROWSER set.
export async function copyCodexLoginLink(options: {
  command: string
  home: string
  wsl: WslUncPathInfo | null
  timeoutMs: number
  cancellation: LoginCancellation
  authenticated: () => boolean
  onAuthUrl: (url: string) => void
}): Promise<void> {
  const { command, home, wsl, cancellation } = options
  const serverArgs = [...CODEX_FILE_AUTH_STORE_ARGS, ...CODEX_DISABLE_PLUGINS_ARGS, 'app-server']
  const args = wsl ? buildWslCodexAppServerArgs(wsl.distro, wsl.linuxPath, serverArgs) : serverArgs
  assertWslDistroAllowed(command, args)
  const controller = new AbortController()
  const completion = Promise.withResolvers<'ok' | 'refused' | null>()
  let loginId: string | null = null
  let finished = false
  cancellation.setSpawnedCancel(() => {
    if (finished || options.authenticated()) {
      return false
    }
    controller.abort()
    return true
  })
  try {
    await runCodexAppServerSession(
      {
        command,
        args,
        cliPath: wsl ? null : command,
        env: wsl ? undefined : { CODEX_HOME: home },
        timeoutMs: options.timeoutMs,
        signal: controller.signal,
        onNotification(method, params) {
          if (method === 'account/login/completed' && loginId) {
            const result = readRecord(params)
            if (result.loginId === loginId) {
              finished = true
              const refused = hasOAuthDenialText(readString(result, 'error') ?? '')
              completion.resolve(result.success === true ? 'ok' : refused ? 'refused' : null)
            }
          }
        }
      },
      async (rpc) => {
        const result = readRecord(await rpc.request('account/login/start', { type: 'chatgpt' }))
        loginId = readString(result, 'loginId')
        const url = readString(result, 'authUrl')
        if (!loginId || !url?.startsWith('https://') || !isCodexLoginAuthUrl(url)) {
          throw new HostCopyError('codexNoSignInLink')
        }
        rpc.signal?.throwIfAborted()
        rpc.signal?.addEventListener('abort', () => completion.resolve(null), { once: true })
        options.onAuthUrl(url)
        const done = await completion.promise
        if (done !== 'ok') {
          const error = new HostCopyError('codexSignInFailed')
          throw done === 'refused' ? Object.assign(error, { signInOutcome: 'refused' }) : error
        }
      }
    )
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    if (providerExecutableMissing(error)) {
      const missing = isWindowsOnlyAgentCommand(command) ? command : 'codex'
      throw codexLoginSpawnError(missing)
    }
    if (error instanceof Error && isInterpreterMissing(error, command)) {
      throw codexLoginSpawnError(command)
    }
    throw error
  }
}

/** The spawn named a CLI that exists. An ENOENT for any other path is not about the CLI. */
function isInterpreterMissing(error: Error, command: string): boolean {
  return (
    isSpawnEnoent(error) &&
    'path' in error &&
    error.path === command &&
    !providerLaunchFolderMissing(error)
  )
}
