import { z } from 'zod'
import { QuiboOrgWorkflowsSchema } from '../../shared/quibo/control-room-schemas'
import type { QuiboTicketSteps } from '../../shared/quibo/ticket-steps'
import type { QuiboGetTicketStepsArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { resolveOrg } from './control-room-service'
import { engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'
import { ticketStepPlace } from './ticket-step-place'

const EngineHistorySchema = lazyZodSchema(() =>
  z.array(
    z.object({
      type: z.string(),
      data: z.record(z.string(), z.unknown()).catch({}),
      createdAt: z.string()
    })
  )
)

const UNAVAILABLE: QuiboTicketSteps = { status: 'unavailable' }

export async function getQuiboTicketSteps(
  { orgName, ticketId, workflowName }: QuiboGetTicketStepsArgs,
  userDataPath?: string
): Promise<QuiboTicketSteps> {
  const org = await resolveOrg(orgName, userDataPath)
  const token = org && (await readOrgEngineToken(org.engineTokenFile))
  if (!org || !token) {
    return UNAVAILABLE
  }
  try {
    const [workflows, history] = await Promise.all([
      engineRpc(org.engineUrl, token, 'workflows.list', QuiboOrgWorkflowsSchema),
      engineRpc(org.engineUrl, token, 'tickets.history', EngineHistorySchema, [ticketId])
    ])
    const steps = workflows.find(({ name }) => name === workflowName)?.steps
    return steps
      ? {
          status: 'ready',
          steps: steps.map(({ name }) => ({ name })),
          place: ticketStepPlace(steps, history),
          moves: history.flatMap(({ type, data: { text }, createdAt }) =>
            type.startsWith('step.') && typeof text === 'string' ? [{ at: createdAt, text }] : []
          )
        }
      : UNAVAILABLE
  } catch {
    return UNAVAILABLE
  }
}
