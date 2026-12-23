import { EpochMsSchema } from '@orca-cloud/push-contract'
import { z } from 'zod'

// Why the agent couldn't do what was asked, as the machine read it from the agent's own typed signals
// (only allowlisted messages). A category this cloud doesn't know reads as agent_error.
export const CONNECTOR_FAILURE_CATEGORIES = [
  'signed_out',
  'usage_limit',
  'not_set_up',
  'folder_missing',
  'agent_error',
  // The machine lost track of the request (a restart it can't account for): it may have finished.
  'unconfirmed'
] as const
export type ConnectorFailureCategory = (typeof CONNECTOR_FAILURE_CATEGORIES)[number]

// Only complete public messages can cross the chat boundary.
export const CONNECTOR_PROVIDER_ERRORS = [
  'API Error: 429 Too Many Requests',
  'API Error: 500 Internal Server Error',
  'API Error: 502 Bad Gateway',
  'API Error: 503 Service Unavailable',
  'API Error: 503 All accounts are temporarily unavailable',
  'API Error: 503 All accounts are temporarily unavailable.',
  'API Error: 504 Gateway Timeout',
  'API Error: 529 Overloaded'
] as const

export const ConnectorFailureSchema = z.object({
  category: z.string().min(1).max(64),
  providerError: z.enum(CONNECTOR_PROVIDER_ERRORS).optional().catch(undefined),
  // The agent's display name, e.g. "Codex".
  agentName: z.string().min(1).max(64).optional(),
  // Present only when the agent said which limit, or when it resets. `model` names the model family
  // a `weeklyModel` limit counts against, e.g. "Fable".
  usageLimit: z
    .object({
      window: z.string().min(1).max(32).optional(),
      resetsAt: EpochMsSchema.optional(),
      model: z.string().min(1).max(32).optional()
    })
    .optional(),
  // The machine's IANA time zone, for sources that can't show a time in each reader's own.
  timeZone: z.string().min(1).max(64).optional()
})
export type ConnectorFailure = z.infer<typeof ConnectorFailureSchema>

// Optional and additive: one a peer can't read is dropped, never the message carrying it.
export const OptionalConnectorFailureSchema = ConnectorFailureSchema.optional().catch(undefined)

export function connectorFailureCategory(failure: ConnectorFailure): ConnectorFailureCategory {
  return CONNECTOR_FAILURE_CATEGORIES.find((known) => known === failure.category) ?? 'agent_error'
}
