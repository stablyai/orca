import { z } from 'zod'
import type { ElicitationRequest, ElicitationResult } from '@anthropic-ai/claude-agent-sdk'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  pendingAcpResolution,
  type AcpRequestPresentation
} from '../../../acp/acp-dialects/acp-dialect'
import {
  acpFormElicitationPresentation,
  acpFormShowsEveryField
} from '../../../acp/requests/acp-form-elicitation'
import { acpUrlElicitationPresentation } from '../../../acp/requests/acp-url-elicitation'
import type { ClaudeElicitationForm } from './claude-prompt-registry'

const ACCEPT_ID = 'accept'
const DECLINE_ID = 'decline'

const resultSchema = lazyZodSchema(() =>
  z.object({
    action: z.enum(['accept', 'decline', 'cancel']),
    content: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
      .optional()
  })
)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEmptyFieldSchema(schema: Record<string, unknown> | undefined): boolean {
  if (schema === undefined) {
    return true
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.length > 0)
  ) {
    return false
  }
  return (
    schema.properties === undefined ||
    (isPlainRecord(schema.properties) && Object.keys(schema.properties).length === 0)
  )
}

function fromPresentation(
  presentation: AcpRequestPresentation,
  url?: { serverName: string; elicitationId: string }
): ClaudeElicitationForm {
  return {
    body: presentation.body,
    ...url,
    reply: (response) => {
      const parsed = resultSchema.safeParse(presentation.reply(response))
      if (!parsed.success) {
        throw new Error('The MCP form answer has an unexpected shape')
      }
      return parsed.data
    }
  }
}

/** A form with no fields only asks the person to say yes or no, as Claude's permission display does. */
function confirmForm(request: ElicitationRequest): ClaudeElicitationForm {
  const asker = request.displayName?.trim() || request.serverName.trim() || 'MCP server'
  const message = request.message.trim()
  const description = request.description?.trim() || message
  return {
    body: {
      kind: 'approval',
      title: request.title?.trim() || `${asker} is asking for your OK`,
      displayName: asker,
      ...(description ? { description } : {}),
      personOnly: true,
      detail: description === message ? null : message || null,
      options: [
        { id: ACCEPT_ID, label: 'Accept', intent: 'allow_once' },
        { id: DECLINE_ID, label: 'Decline', intent: 'reject_once' }
      ],
      resolution: pendingAcpResolution
    },
    reply: (response: AgentSessionPromptResponse | null): ElicitationResult => {
      if (response === null) {
        return { action: 'cancel' }
      }
      if (response.kind === 'option' && response.optionId === ACCEPT_ID) {
        return { action: 'accept', content: {} }
      }
      if (response.kind === 'option' && response.optionId === DECLINE_ID) {
        return { action: 'decline' }
      }
      throw new Error('The MCP request takes Accept or Decline')
    }
  }
}

/** An MCP server's request for input, on the cards Orca already draws for ACP and Codex agents.
 *  Null for a request Orca cannot show in full; Claude is then told the person declined. */
export function claudeElicitationForm(request: ElicitationRequest): ClaudeElicitationForm | null {
  if (request.mode === 'url') {
    try {
      const presentation = acpUrlElicitationPresentation(request)
      return fromPresentation(presentation, {
        serverName: request.serverName,
        elicitationId: presentation.elicitationId
      })
    } catch {
      return null
    }
  }
  if (request.mode !== undefined && request.mode !== 'form') {
    return null
  }
  const schema = request.requestedSchema
  if (
    schema !== undefined &&
    (!isPlainRecord(schema) || (schema.type !== undefined && schema.type !== 'object'))
  ) {
    return null
  }
  if (isEmptyFieldSchema(schema)) {
    return confirmForm(request)
  }
  const params = {
    mode: 'form',
    message: request.message,
    requestedSchema: request.requestedSchema
  }
  try {
    const presentation = acpFormElicitationPresentation(params)
    return acpFormShowsEveryField(params, presentation) ? fromPresentation(presentation) : null
  } catch {
    return null
  }
}
