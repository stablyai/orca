import type { AntigravityChatSignInStatus } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  antigravityChatSignIn,
  readAntigravityChatSignInStatus,
  settled
} from './antigravity-chat-account'
import { antigravitySignInReleased } from './antigravity-chat-sign-in'

// Keep long polls inside typical RPC deadlines.
const WAIT_MS = 20_000

/** The host's status once it moves past `afterRevision`, or after a while. An ended flow reads as
 *  verifying until its run lets go of agy's login, so the account it added is saved first. That
 *  answer carries the revision before the current one, so the end is still news to a client that
 *  holds it. */
export async function waitAntigravityChatSignIn(
  owner: string,
  flowId: string,
  afterRevision: number,
  signal?: AbortSignal
): Promise<AntigravityChatSignInStatus> {
  const read = () => {
    const status = readAntigravityChatSignInStatus(owner)
    if (status.flow?.flowId !== flowId) {
      throw new Error('This sign-in is no longer active in this client.')
    }
    return { ...status, flow: status.flow }
  }
  let release = (): void => {}
  const bounded = new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, WAIT_MS)
    signal?.addEventListener('abort', done, { once: true })
    if (signal?.aborted) {
      done()
    }
    release = done
  })
  let stopListening = (): void => {}
  try {
    const status = read()
    if (status.revision <= afterRevision && !settled(status.flow.phase)) {
      await Promise.race([
        new Promise<void>((resolve) => (stopListening = antigravityChatSignIn.subscribe(resolve))),
        bounded
      ])
    }
    // The shown flow is the running one: a new flow can't start until this one's run ends.
    const run = antigravitySignInReleased()
    if (run && settled(read().flow.phase)) {
      const released = await Promise.race([run.then(() => true), bounded.then(() => false)])
      if (!released) {
        const status = read()
        return {
          ...status,
          revision: status.revision - 1,
          flow: { ...status.flow, phase: 'verifying' }
        }
      }
    }
    return read()
  } finally {
    stopListening()
    release()
  }
}
