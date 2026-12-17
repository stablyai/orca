import { translate } from '@/i18n/i18n'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  CODEX_BROWSER_SIGN_IN_MS,
  CODEX_CALLBACK_PATH,
  CODEX_CALLBACK_PORT,
  codexBrowserSignInState
} from '../../../../../shared/agent-accounts/codex/codex-browser-sign-in'
import {
  retryLostAnswers,
  type HostAccountSignInRun
} from '../../../../../shared/agent-accounts/host-account-sign-in-run'
import { isLostHostAnswer } from './host-sign-in-lost-answers'

/** Reserve the browser return before asking the server to start a login. */
export async function openCodexBrowserSignIn(notify: () => void) {
  const api = window.api.oauthLoopback
  const opened = await api
    ?.open({
      host: 'localhost',
      port: CODEX_CALLBACK_PORT,
      path: CODEX_CALLBACK_PATH,
      requireState: true,
      timeoutMs: CODEX_BROWSER_SIGN_IN_MS + 60_000
    })
    .catch(() => null)
  if (!api || !opened) {
    throw new Error(
      translate(
        'accounts.hostSignIn.errors.codexPort',
        'Orca could not listen on port 1455 on this device. Close any other Codex login or choose “Sign in with a device code”.'
      )
    )
  }
  const { listenerId } = opened
  let started = false
  let closed = false
  const waiting = (run: HostAccountSignInRun): boolean =>
    !closed && !run.cancelRequested && run.status?.phase === 'waiting'

  const relay = async (run: HostAccountSignInRun): Promise<void> => {
    const prompt = run.status?.prompt
    const expectedState = prompt?.codexBrowser && codexBrowserSignInState(prompt.url)
    if (!expectedState || !(await api.arm({ listenerId, expectedState }))) {
      throw new Error('Could not prepare the Codex callback.')
    }
    if (!waiting(run)) {
      return
    }
    browser.ready = true
    notify()
    // The callback listener is on this desktop even for a remote workspace.
    openAppHttpLink(prompt.url, { destination: 'system' })
    const result = await api.wait({ listenerId })
    const code = result.status === 'received' && new URLSearchParams(result.query).get('code')
    if (!code) {
      throw new Error('Codex did not return a code.')
    }
    let retry = false
    await retryLostAnswers(async () => {
      // The host may have accepted the one-time code before its reply was lost.
      if (retry && waiting(run)) {
        await run.refreshStatus()
      }
      if (waiting(run)) {
        retry = true
        await run.submitCode(code)
      }
    }, isLostHostAnswer)
  }

  const browser = {
    ready: false,
    failed: false,
    update(run: HostAccountSignInRun) {
      if (started || !waiting(run)) {
        return
      }
      started = true
      void relay(run).catch(() => {
        if (waiting(run)) {
          browser.failed = true
          void run.cancel().catch(() => {})
        }
      })
    },
    finish(ok: boolean) {
      closed = true
      void api.finish({ listenerId, outcome: { ok } }).catch(() => {})
    }
  }
  return browser
}
