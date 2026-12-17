import { get } from 'node:http'
import {
  CODEX_BROWSER_SIGN_IN_MS,
  CODEX_CALLBACK_PATH,
  CODEX_CALLBACK_PORT,
  codexBrowserSignInState
} from '../../../shared/agent-accounts/codex/codex-browser-sign-in'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import type { HostAccountSignInChannel } from '../../../shared/agent-accounts/host-account-sign-in-types'
import { runCodexAppServerSession } from '../../codex/app-server/codex-app-server-session'
import { CODEX_DISABLE_PLUGINS_ARGS } from '../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandAsync } from '../../codex-cli/command'
import { isProviderRecord } from '../../provider-process/provider-json-record'
import { assertPortNotShadowingListener } from '../../runtime/rpc/transports/websocket/shadowed-port-probe'

function getCodexPage(path: string, signal?: AbortSignal): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    get(
      { host: '127.0.0.1', port: CODEX_CALLBACK_PORT, path, agent: false, signal },
      (response) => {
        response.resume()
        resolve(response.statusCode)
      }
    ).on('error', reject)
  })
}

/** Codex handles PKCE and credential storage without opening a browser on the remote host. */
export async function runCodexBrowserSignIn(
  home: string,
  channel: HostAccountSignInChannel,
  setCancel: (cancel: () => boolean) => void
): Promise<void> {
  const stop = new AbortController()
  let accepted = false
  setCancel(() => {
    if (stop.signal.aborted || accepted) {
      return false
    }
    stop.abort()
    return true
  })

  const command = await resolveCodexCommandAsync()
  let loginId: string | undefined
  const completed = Promise.withResolvers<boolean>()
  try {
    await runCodexAppServerSession(
      {
        command,
        cliPath: command,
        args: [
          '-c',
          'cli_auth_credentials_store=file',
          ...CODEX_DISABLE_PLUGINS_ARGS,
          'app-server'
        ],
        cwd: home,
        env: { CODEX_HOME: home },
        signal: stop.signal,
        timeoutMs: CODEX_BROWSER_SIGN_IN_MS,
        onClose: () => completed.resolve(false),
        onNotification(method, params) {
          if (
            method === 'account/login/completed' &&
            loginId &&
            isProviderRecord(params) &&
            params.loginId === loginId
          ) {
            accepted = params.success === true
            completed.resolve(accepted)
          }
        }
      },
      async (rpc) => {
        // Codex otherwise tries to cancel an existing login on this port.
        await assertPortNotShadowingListener('127.0.0.1', CODEX_CALLBACK_PORT)
        const start = await rpc.request('account/login/start', { type: 'chatgpt' })
        if (
          !isProviderRecord(start) ||
          start.type !== 'chatgpt' ||
          typeof start.loginId !== 'string' ||
          !start.loginId ||
          typeof start.authUrl !== 'string'
        ) {
          throw new Error('Codex browser sign-in unavailable.')
        }
        const state = codexBrowserSignInState(start.authUrl)
        if (!state) {
          throw new Error('Unexpected Codex sign-in link.')
        }
        loginId = start.loginId
        channel.onPrompt({
          url: start.authUrl,
          userCode: null,
          needsCode: false,
          codexBrowser: true
        })
        const code = await Promise.race([channel.nextCode(), completed.promise])
        if (typeof code === 'string') {
          const query = new URLSearchParams({ code, state })
          const status = await getCodexPage(`${CODEX_CALLBACK_PATH}?${query}`, rpc.signal)
          if (status !== 200 && status !== 302 && status !== 303) {
            throw new Error('Codex refused the callback.')
          }
          accepted = true
          if (status !== 200) {
            // Never follow the redirect. Only the Codex notification confirms sign-in.
            void getCodexPage('/success', rpc.signal).catch(() => {})
          }
        }
        if (!(await completed.promise)) {
          throw new Error('Codex rejected the sign-in.')
        }
      }
    )
  } catch (error) {
    if (isProviderRecord(error) && error.code === 'EADDRINUSE') {
      throw new Error(
        'Port 1455 is busy on the server. Finish the other sign-in or use a device code.'
      )
    }
    // CLI diagnostics and HTTP errors may contain OAuth parameters.
    throw new Error(
      stop.signal.aborted
        ? CODEX_LOGIN_CANCELLED_MESSAGE
        : 'Codex browser sign-in failed on the server. Try again or use the device code option.'
    )
  }
}
