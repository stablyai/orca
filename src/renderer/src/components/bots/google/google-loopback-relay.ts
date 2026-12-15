import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { openOwnedRemoteLoopback } from '@/runtime/mcp-servers/remote-oauth-loopback'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { GoogleSignInPrompt } from '../../../../../shared/google/google-connect-types'
import type { OauthLoopbackOutcome } from '../../../../../shared/oauth-loopback-ipc'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export async function openGoogleLoopback(target: RuntimeClientTarget) {
  const handle =
    target.kind === 'environment' && !isPairedWebClientWindow()
      ? await openOwnedRemoteLoopback(undefined, '/google/callback')
      : null
  if (!handle) {
    return null
  }
  const settled = Promise.withResolvers<OauthLoopbackOutcome>()
  const arm = (p: GoogleSignInPrompt, finish: (u: string) => Promise<void>, fallback: () => void) =>
    handle.armForAttempt(
      { authorizationUrl: p.authorizeUrl, redirectUri: p.redirectUri, expiresAt: p.expiresAt },
      ({ callbackUrl }) =>
        finish(callbackUrl).then(
          () => settled.promise,
          (err) => {
            fallback()
            return { ok: false, line: errorMessage(err) }
          }
        ),
      fallback
    )
  const settleWith = <T>(work: Promise<T>): Promise<T> =>
    work.then(
      (v) => (settled.resolve({ ok: true }), v),
      (err) => {
        settled.resolve({ ok: false, line: errorMessage(err) })
        throw err
      }
    )
  const cancel = (): void => {
    handle.cancel()
    settled.resolve({ ok: false })
  }
  return { port: handle.port, arm, settleWith, cancel }
}
