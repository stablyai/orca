import { z } from 'zod'
import type { QuiboTicketComments } from '../../shared/quibo/ticket-comments'
import type { QuiboGetTicketCommentsArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveOrg } from './control-room-service'
import { engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

const MAX_COMMENTS = 100

const EngineCommentsSchema = lazyZodSchema(() =>
  z.array(z.object({ id: z.string(), body: z.string(), createdAt: z.string() }))
)

export async function getQuiboTicketComments(
  { orgName, ticketId }: QuiboGetTicketCommentsArgs,
  userDataPath?: string
): Promise<QuiboTicketComments> {
  const org = await resolveOrg(orgName, userDataPath)
  const token = org && (await readOrgEngineToken(org.engineTokenFile))
  if (!org || !token) {
    return { status: 'unavailable' }
  }
  try {
    const found = await engineRpc(org.engineUrl, token, 'tickets.comments', EngineCommentsSchema, [
      ticketId
    ])
    return {
      status: 'ready',
      comments: found
        .slice(-MAX_COMMENTS)
        .map(({ id, body, createdAt }) => ({ id, at: createdAt, text: body }))
    }
  } catch {
    return { status: 'unavailable' }
  }
}
