import { z } from 'zod'
import type { QuiboActionResult } from '../../shared/quibo/control-room-types'
import type { QuiboAnswerTicketArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { friendlyEngineError, launchQuiboTicket, resolveOrg } from './control-room-service'
import { engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'
import { getQuiboTicketComments } from './ticket-comments'

/** Puts the answer on the ticket, then launches it: the next agent reads the answer in its prompt. */
export async function answerQuiboTicket(
  { orgName, ticketId, text }: QuiboAnswerTicketArgs,
  userDataPath?: string
): Promise<QuiboActionResult> {
  const org = await resolveOrg(orgName, userDataPath)
  const token = org && (await readOrgEngineToken(org.engineTokenFile))
  if (!org || !token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  const read = await getQuiboTicketComments({ orgName, ticketId }, userDataPath)
  // Sent again after a launch that failed: the ticket already has it.
  const posted = read.status === 'ready' && read.comments.at(-1)?.text === text
  if (!posted) {
    try {
      await engineRpc(org.engineUrl, token, 'tickets.comment', z.unknown(), [ticketId, text])
    } catch (error) {
      return { ok: false, error: friendlyEngineError(error) }
    }
  }
  return launchQuiboTicket({ orgName, ticketId }, userDataPath)
}
