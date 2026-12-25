import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import type { WslUncPathInfo } from '../../../shared/file-access/wsl-paths'
import { runCodexAppServerSession } from '../../codex/app-server/codex-app-server-session'
import { readRecord, readString } from '../../codex/app-server/codex-item-field-readers'
import { CODEX_DISABLE_PLUGINS_ARGS } from '../../codex-cli/codex-read-only-app-server-args'
import {
  codexSpawnEnoent,
  isSpawnEnoent,
  isWindowsOnlyAgentCommand
} from '../../codex-cli/windows-only-agent-cli'
import { buildWslCodexAppServerArgs } from '../../codex-cli/wsl-codex-command'
import {
  providerExecutableMissing,
  providerLaunchFolderMissing
} from '../../provider-process/provider-executable-missing'
import { isCodexLoginAuthUrl } from './codex-login-auth-url'
import type { LoginCancellation } from './codex-login-types'
import { PROXY_ENVIRONMENT_KEYS } from '../../../shared/network/network-proxy'
import { withSettingsProxyEnv } from '../../network/configured-proxy-child-env'

/** Copy-link login runs the host app server with the Settings proxy, never the whole login env. */
export async function runCopyLinkLogin(options: {
  command: string
  home: string
  wsl: WslUncPathInfo | null
  timeoutMs: number
  cancellation: LoginCancellation
  authenticated: () => boolean
  onAuthUrl: (url: string) => void
}): Promise<void> {
  const env = options.wsl ? undefined : copyLinkEnv(options.home)
  if (options.cancellation.isCancelled()) {
    throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
  }
  return copyCodexLoginLink({ ...options, env })
}

function copyLinkEnv(home: string): Record<string, string> {
  const proxy: Record<string, string> = { CODEX_HOME: home }
  for (const [key, value] of Object.entries(withSettingsProxyEnv({ ...process.env }) ?? {})) {
    if (value !== undefined && PROXY_ENVIRONMENT_KEYS.includes(key)) {
      proxy[key] = value
    }
  }
  return proxy
}

// The app server returns the browser URL to its client. The login CLI can open it even with BROWSER set.
export async function copyCodexLoginLink(options: {
  command: string
  home: string
  wsl: WslUncPathInfo | null
  /** Proxy environment plus CODEX_HOME for the host app server; WSL keeps its own. */
  env?: Record<string, string>
  timeoutMs: number
  cancellation: LoginCancellation
  authenticated: () => boolean
  onAuthUrl: (url: string) => void
}): Promise<void> {
  const { command, wsl, cancellation } = options
  const serverArgs = [...CODEX_DISABLE_PLUGINS_ARGS, 'app-server']
  const args = wsl ? buildWslCodexAppServerArgs(wsl.distro, wsl.linuxPath, serverArgs) : serverArgs
  assertWslDistroAllowed(command, args)
  const controller = new AbortController()
  const completion = Promise.withResolvers<boolean>()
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
        env: wsl ? undefined : options.env,
        timeoutMs: options.timeoutMs,
        signal: controller.signal,
        onNotification(method, params) {
          if (method === 'account/login/completed' && loginId) {
            const result = readRecord(params)
            if (result.loginId === loginId) {
              finished = true
              completion.resolve(result.success === true)
            }
          }
        }
      },
      async (rpc) => {
        const result = readRecord(await rpc.request('account/login/start', { type: 'chatgpt' }))
        loginId = readString(result, 'loginId')
        const url = readString(result, 'authUrl')
        if (!loginId || !url?.startsWith('https://') || !isCodexLoginAuthUrl(url)) {
          throw new Error('Codex did not return a sign-in link.')
        }
        rpc.signal?.throwIfAborted()
        rpc.signal?.addEventListener('abort', () => completion.resolve(false), { once: true })
        options.onAuthUrl(url)
        if (!(await completion.promise)) {
          throw new Error('Codex sign-in failed. Please try again.')
        }
      }
    )
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    if (providerExecutableMissing(error)) {
      const missing = isWindowsOnlyAgentCommand(command) ? command : 'codex'
      throw new Error(codexSpawnEnoent(missing).message)
    }
    if (error instanceof Error && isInterpreterMissing(error, command)) {
      throw new Error(codexSpawnEnoent(command).message)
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
