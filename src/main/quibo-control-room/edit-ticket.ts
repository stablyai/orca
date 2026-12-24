import { z } from 'zod'
import type { QuiboActionResult } from '../../shared/quibo/control-room-types'
import type { QuiboEditTicketArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const StoredTicketSchema = lazyZodSchema(() =>
  z.object({ version: z.number(), title: z.string(), body: z.string().nullish() })
)

const CHANGED = 'Someone changed this ticket meanwhile. Close this and open it again to see how.'

/** Writes the changed texts, unless one of them is no longer what the person started from. */
export async function editQuiboTicket(
  { orgName, ticketId, title, body }: QuiboEditTicketArgs,
  userDataPath?: string
): Promise<QuiboActionResult> {
  const org = await resolveOrg(orgName, userDataPath)
  const token = org && (await readOrgEngineToken(org.engineTokenFile))
  if (!org || !token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  try {
    const stored = await engineRpc(org.engineUrl, token, 'tickets.get', StoredTicketSchema, [
      ticketId
    ])
    const overtaken =
      (title && title.from !== stored.title) || (body && body.from !== (stored.body ?? ''))
    if (overtaken) {
      return { ok: false, error: CHANGED }
    }
    await engineRpc(org.engineUrl, token, 'tickets.update', z.unknown(), [
      ticketId,
      stored.version,
      { ...(title ? { title: title.to } : {}), ...(body ? { body: body.to } : {}) }
    ])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: friendlyEngineError(error) }
  }
}
