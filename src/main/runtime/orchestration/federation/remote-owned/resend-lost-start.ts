import { UnsentRequestError } from '../unsent-request-error'
import { serverAnswered } from './remote-owed-actions'
import { failedBeforeSending } from './remote-owned-answers'
import { isRemoteServerUnreachable } from './remote-server-unreachable'

const RESEND_DELAY_MS = 1_000

// Refused before the server looks at the start, so they say nothing about the send it may have taken.
const REFUSED_UNREAD = new Set([
  'orchestration_migration_required',
  'runtime_compat_block',
  'runtime_manually_disconnected',
  'unauthorized'
])

/** Sends a start again, under its one request ID, while the server can't be reached: it joins or
 *  replays a start it already took, so a lost reply never becomes a second worker. */
export async function resendLostStart(
  budgetMs: number,
  send: (timeoutMs: number) => Promise<unknown>
): Promise<unknown> {
  const deadline = performance.now() + budgetMs
  let lost: unknown
  for (;;) {
    try {
      return await send(Math.max(1, Math.floor(deadline - performance.now())))
    } catch (error) {
      const unreachable = isRemoteServerUnreachable(error)
      if (lost ? answersTheStart(error) : !unreachable || failedBeforeSending(error)) {
        throw error
      }
      lost ??= error
      if (!unreachable || performance.now() + RESEND_DELAY_MS >= deadline) {
        throw lost
      }
      await new Promise((resolve) => setTimeout(resolve, RESEND_DELAY_MS))
    }
  }
}

function answersTheStart(error: unknown): boolean {
  return (
    serverAnswered(error) &&
    !(error instanceof UnsentRequestError) &&
    !(error instanceof Error && 'code' in error && REFUSED_UNREAD.has(String(error.code)))
  )
}
