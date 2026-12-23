import { z } from 'zod'
import type { QuiboCreateTicketResult } from '../../shared/quibo/create-ticket-result'
import type { QuiboCreateTicketArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveOrg } from './control-room-service'
import { EngineClientError, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const CreatedTicketSchema = lazyZodSchema(() => z.object({ id: z.string() }))

/** Adds an open ticket to the organisation's engine, which itself decides whether it waits for Launch. */
export async function createQuiboTicket(
  { orgName, projectId, title, body, internalFor, workflowName }: QuiboCreateTicketArgs,
  userDataPath?: string
): Promise<QuiboCreateTicketResult> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { ok: false, error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  try {
    const { id } = await engineRpc(
      org.engineUrl,
      token,
      // An engine that does not know internal tickets has no such method, so it makes no other kind.
      internalFor ? 'tickets.createInternal' : 'tickets.create',
      CreatedTicketSchema,
      [
        internalFor
          ? { projectId, title, body, assignedTo: internalFor }
          : // The first engines with Auto-start hold only tickets that say `fromTasks`; others ignore it.
            {
              projectId,
              title,
              body,
              fromTasks: true,
              ...(workflowName ? { workflowName } : {})
            }
      ],
      10_000
    )
    return { ok: true, ticketId: id }
  } catch (error) {
    // Why: after a timeout the engine may still have added it, and a second try would add another.
    if (!(error instanceof EngineClientError)) {
      return { ok: false, unconfirmed: true }
    }
    return {
      ok: false,
      error:
        internalFor && error.code === 'not-found'
          ? 'The Quibo Engine of this organisation needs a newer version for internal tickets.'
          : error.message
    }
  }
}
