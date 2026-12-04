/** Waiting for a submitted agent login's verdict, and asking the page whether a challenge is up. */
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { BROWSER_PASSWORDS_TO_GUEST_CHANNELS } from '../../shared/browser/passwords/browser-passwords-types'
import type {
  BrowserPasswordAgentChallengeProbe,
  BrowserPasswordAgentLoginResult
} from '../../shared/browser/passwords/browser-password-agent-login'
import { browserPasswordAgentResultForVerdict } from './browser-password-agent-login-rules'
import type {
  BrowserPasswordLoginOutcome,
  BrowserPasswordLoginTracker
} from './browser-password-login-tracker'

const PROBE_REPLY_TIMEOUT_MS = 2000
// The tracker needs up to 6 s for a same-page failure and 2.5 s after the next page is ready.
const VERDICT_DEADLINE_MS = 20_000

export type BrowserPasswordAgentGuestRequest = (
  guest: WebContents,
  channel: string,
  request: { requestId: string },
  timeoutMs: number
) => Promise<unknown>

export type BrowserPasswordAgentWait = (delayMs: number) => {
  promise: Promise<void>
  cancel: () => void
}

const UNCHECKED_SIGN_IN_DETAIL =
  'The site took the sign-in, but the page did not answer when Orca checked it for a one-time code, CAPTCHA, passkey or device check. Take a snapshot to see where the page is before going on.'

/** Whether a code, passkey or CAPTCHA screen is up, or null when the page gave no answer. */
export async function probeBrowserPasswordAgentChallenge(
  request: BrowserPasswordAgentGuestRequest,
  guest: WebContents
): Promise<boolean | null> {
  if (guest.isDestroyed()) {
    return null
  }
  const probe: BrowserPasswordAgentChallengeProbe = { requestId: randomUUID() }
  const reply = await request(
    guest,
    BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentProbe,
    probe,
    PROBE_REPLY_TIMEOUT_MS
  )
  if (
    typeof reply !== 'object' ||
    reply === null ||
    !('challenge' in reply) ||
    !('requestId' in reply) ||
    reply.requestId !== probe.requestId ||
    typeof reply.challenge !== 'boolean'
  ) {
    return null
  }
  return reply.challenge
}

export function awaitBrowserPasswordAgentVerdict(
  wait: BrowserPasswordAgentWait,
  tracker: Pick<BrowserPasswordLoginTracker, 'awaitNextAttemptOutcome'>
): { verdict: Promise<BrowserPasswordLoginOutcome | 'deadline'>; cancel: () => void } {
  let stopListening = (): void => {}
  const deadline = wait(VERDICT_DEADLINE_MS)
  const verdict = new Promise<BrowserPasswordLoginOutcome | 'deadline'>((resolve) => {
    stopListening = tracker.awaitNextAttemptOutcome(resolve)
    void deadline.promise.then(() => resolve('deadline'))
  })
  return {
    verdict,
    cancel: () => {
      stopListening()
      deadline.cancel()
    }
  }
}

export type BrowserPasswordAgentVerdictWait = ReturnType<typeof awaitBrowserPasswordAgentVerdict>

/** How a submitted login ended, counting a code, passkey or CAPTCHA screen that is up after it. */
export async function settleBrowserPasswordAgentVerdict(
  request: BrowserPasswordAgentGuestRequest,
  guest: WebContents,
  wait: BrowserPasswordAgentVerdictWait,
  entryId: string
): Promise<BrowserPasswordAgentLoginResult> {
  const outcome = await wait.verdict
  wait.cancel()
  const challenge =
    outcome === 'deadline' || outcome === 'abandoned'
      ? false
      : await probeBrowserPasswordAgentChallenge(request, guest)
  // Why not signed_in: with no answer the page may be waiting for a one-time code.
  if (challenge === null && outcome === 'succeeded') {
    return { status: 'timeout', entryId, detail: UNCHECKED_SIGN_IN_DETAIL }
  }
  return browserPasswordAgentResultForVerdict(outcome, challenge === true, entryId)
}
