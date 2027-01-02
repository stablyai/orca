// The invite email for someone a bot was just shared with, sent by Orca Cloud's sign-in service as
// this host's signed-in account (the bot's owner). Only the email: the share stands either way.
import type { OrcaCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-store'
import { mainSessionFetch } from '../../network/main-session-fetch'
import * as z from 'zod'
import { OrcaCloudRequestError } from '../../orca-profiles/cloud-auth/profile-cloud-client'
import type { BotMascotId } from '#shared/bot-avatar'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const InviteAnswer = lazyZodSchema(() => z.object({ sent: z.boolean() }))

/** `requestId`: one per press of Share or Resend, so no retry inside it mails twice. */
type BotInviteEmail = {
  to: string
  agentName: string
  mascot?: BotMascotId
  requestId: string
  /** The account of the Admin who shared it, whom the email then names; absent for the owner. */
  sharedBy?: string
}

/** A call as the host's signed-in account, with its access token and the sign-in service's address. */
export type BotInviteCloudCall = <T>(
  operation: (accessToken: string, apiBaseUrl: string, session: OrcaCloudSession) => Promise<T>
) => Promise<{ status: 'ok'; value: T } | { status: 'reconnect-required' }>

/** One invite request; a rejected access token throws so the session refreshes and retries once. */
async function postBotInvite(
  apiBaseUrl: string,
  accessToken: string,
  invite: BotInviteEmail,
  signal: AbortSignal,
  fetchImpl: typeof fetch = mainSessionFetch
): Promise<boolean> {
  const response = await fetchImpl(`${apiBaseUrl}/v1/desktop/agent-invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      to: invite.to,
      agentName: invite.agentName,
      ...(invite.mascot ? { mascot: invite.mascot } : {}),
      requestId: invite.requestId,
      ...(invite.sharedBy ? { sharedBy: invite.sharedBy } : {})
    }),
    redirect: 'error',
    signal
  })
  if (response.status === 401) {
    throw new OrcaCloudRequestError(401)
  }
  // Past its hourly limit (429), on an older cloud with no such route (404), and in log mode or on
  // a refusal (sent: false), the email waits for Resend.
  if (!response.ok) {
    return false
  }
  const answer = InviteAnswer.safeParse(await response.json().catch(() => null))
  return answer.data?.sent === true
}

/** Whether the email went out; false (Email not sent) on a host with no Orca Cloud. `signal`
 *  ends the wait. Never throws, since a share is never refused for its email. */
export async function sendBotInviteEmail(
  call: BotInviteCloudCall | null,
  invite: BotInviteEmail,
  signal: AbortSignal
): Promise<boolean> {
  if (!call) {
    return false
  }
  try {
    const result = await waitForPromiseWithSignal(
      call((token, apiBaseUrl) => postBotInvite(apiBaseUrl, token, invite, signal)),
      signal
    )
    return result.status === 'ok' && result.value
  } catch (error) {
    const reason = error instanceof OrcaCloudRequestError ? 'sign-in-refused' : 'unreachable'
    console.warn('[bots] invite email not sent', { step: 'mail', reason })
    return false
  }
}
