import { AGENT_STATUS_MAX_FIELD_LENGTH } from '../../../agent-status/contracts/agent-status-field-normalization'

/** First recorded message in a notice, before status text is flattened. */
export type AgentMailPreview = {
  address: string
  name?: string
  subject?: string
  count: number
}

export function isAgentMailPreview(value: unknown): value is AgentMailPreview {
  const bounded = (field: unknown) =>
    typeof field === 'string' && field.length > 0 && field.length <= AGENT_STATUS_MAX_FIELD_LENGTH
  return (
    typeof value === 'object' &&
    value !== null &&
    'address' in value &&
    bounded(value.address) &&
    'count' in value &&
    typeof value.count === 'number' &&
    Number.isSafeInteger(value.count) &&
    value.count > 0 &&
    (!('name' in value) || bounded(value.name)) &&
    (!('subject' in value) || bounded(value.subject))
  )
}

export function sameMailPreview(a?: AgentMailPreview, b?: AgentMailPreview): boolean {
  return (
    a === b ||
    (a?.address === b?.address &&
      a?.name === b?.name &&
      a?.subject === b?.subject &&
      a?.count === b?.count)
  )
}

export type AgentSessionPromptPreview = {
  latestPrompt: string
  mailPreview?: AgentMailPreview
}
