import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { redactProviderTokens } from '#shared/observability/redactor'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '#shared/agent-accounts/codex/codex-auth-errors'
import type { WslUncPathInfo } from '#shared/file-access/wsl-paths'
import { bareCommandAbsentFromSpawnPath } from '../../native-chat/agent-launch/structured-agent-command-resolution'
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
  providerLaunchFailed,
  providerLaunchFolderMissing
} from '../../provider-process/provider-executable-missing'
import { isCodexLoginAuthUrl } from './codex-login-auth-url'
import { codexLoginSpawnError } from './codex-login-spawn-error'
import type { LoginCancellation } from './codex-login-types'
import { watchWindowsLoginAuth } from './codex-login-auth-snapshot'
import {
  CodexAppServerTimeoutError,
  isCodexAppServerRequestError,
  isCodexMethodRefusal
} from '../../codex/app-server/codex-app-server-request-error'
import { loginFailureReason, withSignInReason } from '../../telemetry/sign-in-failure'
import { hasOAuthDenialText } from '../../telemetry/account-sign-in-telemetry'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

// Codex 0.36 never answers this version's first message; one that is only slow can sign in from its window too.
const NO_ANSWER_MS = 15_000

/** Codex 0.46 refuses a method it doesn't know without naming it. */
const isLoginUnknown = (error: unknown): boolean =>
  isCodexMethodRefusal(error) ||
  (isCodexAppServerRequestError(error) && error.message.endsWith(' failed: Invalid request'))

// The app server returns the browser URL to its client. The login CLI can open it even with BROWSER set.
export async function copyCodexLoginLink(options: {
  command: string
  hostEnv: Record<string, string>
  envToDelete?: string[]
  wsl: WslUncPathInfo | null
  timeoutMs: number
  cancellation: LoginCancellation
  authenticated: () => boolean
  onAuthUrl: (url: string) => void
  openAuthUrl?: ((url: string) => void) | null
}): Promise<void | 'console'> {
  const { command, hostEnv, wsl, cancellation } = options
  const serverArgs = [...CODEX_FILE_AUTH_STORE_ARGS, ...CODEX_DISABLE_PLUGINS_ARGS, 'app-server']
  const args = wsl ? buildWslCodexAppServerArgs(wsl.distro, wsl.linuxPath, serverArgs) : serverArgs
  assertWslDistroAllowed(command, args)
  const controller = new AbortController()
  const completion = Promise.withResolvers<'ok' | Error | null>()
  let loginId: string | null = null
  let finished = false
  let stopWatching: (() => void) | undefined
  let unanswered = false
  const noAnswer = options.openAuthUrl
    ? setTimeout(() => {
        unanswered = true
        controller.abort()
      }, NO_ANSWER_MS)
    : undefined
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
        env: wsl ? undefined : hostEnv,
        envToDelete: wsl ? undefined : options.envToDelete,
        timeoutMs: options.timeoutMs,
        signal: controller.signal,
        onNotification(method, params) {
          if (method === 'account/login/completed' && loginId) {
            const result = readRecord(params)
            if (result.loginId === loginId) {
              finished = true
              const detail = readString(result, 'error') ?? ''
              completion.resolve(
                result.success === true ||
                  (options.openAuthUrl && !isLoginRefusal(detail) && options.authenticated())
                  ? 'ok'
                  : completionError(detail, Boolean(options.openAuthUrl))
              )
            }
          }
        }
      },
      async (rpc) => {
        const result = readRecord(await rpc.request('account/login/start', { type: 'chatgpt' }))
        clearTimeout(noAnswer)
        loginId = readString(result, 'loginId')
        const url = readString(result, 'authUrl')
        if (!loginId || !url?.startsWith('https://') || !isCodexLoginAuthUrl(url)) {
          throw new HostCopyError('codexNoSignInLink')
        }
        rpc.signal?.throwIfAborted()
        rpc.signal?.addEventListener('abort', () => completion.resolve(null), { once: true })
        options.onAuthUrl(url)
        if (options.openAuthUrl) {
          stopWatching = watchWindowsLoginAuth(options.authenticated, () =>
            completion.resolve('ok')
          )
          options.openAuthUrl(url)
        }
        const done = await completion.promise
        if (done !== 'ok') {
          throw done ?? new HostCopyError('codexSignInFailed')
        }
      }
    )
  } catch (error) {
    if (unanswered && !cancellation.isCancelled()) {
      return 'console'
    }
    if (controller.signal.aborted) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    if (options.openAuthUrl && loginId && !finished && options.authenticated()) {
      return
    }
    if (error instanceof CodexAppServerTimeoutError) {
      throw Object.assign(new HostCopyError('codexSignInTimedOut'), { signInOutcome: 'timeout' })
    }
    if (providerExecutableMissing(error)) {
      const needsConsole =
        options.openAuthUrl &&
        (await waitForPromiseWithSignal(
          powerShellFindsCodex(command, hostEnv),
          controller.signal
        ).catch(() => false))
      if (controller.signal.aborted) {
        throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
      }
      if (needsConsole) {
        return 'console'
      }
      const missing = isWindowsOnlyAgentCommand(command) ? command : 'codex'
      throw codexLoginSpawnError(missing)
    }
    if (error instanceof Error && isInterpreterMissing(error, command)) {
      throw codexLoginSpawnError(command)
    }
    if (error instanceof Error && !(error instanceof HostCopyError)) {
      const { message } = error
      const redacted = wsl ? message : redactProviderTokens(message)
      if (redacted !== message) {
        error.message = redacted
      }
      if (
        providerLaunchFailed(error) ||
        ('syscall' in error && String(error.syscall).startsWith('spawn'))
      ) {
        const cli = 'path' in error && error.path === command && !providerLaunchFolderMissing(error)
        throw withSignInReason(error, cli ? 'cli_unrunnable' : 'unknown')
      }
      // Older CLIs can exit without a diagnostic before returning the sign-in link.
      if (
        options.openAuthUrl &&
        !loginId &&
        (!isCodexAppServerRequestError(error) || isLoginUnknown(error))
      ) {
        return 'console'
      }
      if (isLoginUnknown(error)) {
        throw withSignInReason(error, 'unsupported_cli')
      }
      if ('code' in error && (error.code === 'EPIPE' || error.code === 'ECONNRESET')) {
        throw withSignInReason(error, 'process_exit')
      }
      if (error.message.startsWith('codex app-server exited before completing the session')) {
        throw withSignInReason(error, loginFailureReason(message))
      }
      if (!loginId && !('syscall' in error)) {
        throw withSignInReason(error, loginFailureReason(message, 'link_failed'))
      }
    }
    throw error
  } finally {
    clearTimeout(noAnswer)
    stopWatching?.()
  }
}

/** Only PowerShell starts a `codex.ps1`, so an install with nothing else needs the console. */
async function powerShellFindsCodex(
  command: string,
  hostEnv: Record<string, string>
): Promise<boolean> {
  const path = hostEnv.PATH ?? process.env.PATH ?? process.env.Path
  return (
    command === 'codex' && !(await bareCommandAbsentFromSpawnPath('codex.ps1', path, process.cwd()))
  )
}

function isLoginRefusal(detail: string): boolean {
  return (
    hasOAuthDenialText(detail) ||
    detail === 'required ChatGPT backend conflicts with workspace routing' ||
    detail === 'Sign in to a government workspace to use the configured government backend.'
  )
}

function completionError(detail: string, showDetail: boolean): Error {
  const error =
    showDetail && detail
      ? new Error(`Codex login failed: ${redactProviderTokens(detail)}`)
      : new HostCopyError('codexSignInFailed')
  if (hasOAuthDenialText(detail)) {
    return Object.assign(error, { signInOutcome: 'refused' })
  }
  if (detail === 'Login server error: Login cancelled') {
    return withSignInReason(error, 'taken_over')
  }
  return withSignInReason(error, loginFailureReason(detail, 'unknown'))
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
