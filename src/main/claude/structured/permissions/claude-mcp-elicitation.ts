import { z } from 'zod'
import type { ElicitationRequest, ElicitationResult } from '@anthropic-ai/claude-agent-sdk'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { AcpRequestPresentation } from '../../../acp/acp-dialects/acp-dialect'
import { pendingAcpResolution } from '../../../acp/acp-dialects/acp-dialect'
import {
  acpFormElicitationPresentation,
  acpFormShowsEveryRequiredField
} from '../../../acp/requests/acp-form-elicitation'
import { acpUrlElicitationPresentation } from '../../../acp/requests/acp-url-elicitation'
import type { ClaudeElicitationForm } from './claude-prompt-registry'

const CONFIRM_ACCEPT_OPTION_ID = 'accept'
const CONFIRM_DECLINE_OPTION_ID = 'decline'

const resultSchema = lazyZodSchema(() =>
  z.object({
    action: z.enum(['accept', 'decline', 'cancel']),
    content: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
      .optional()
  })
)

/** The shared card builders answer in MCP's reply shape; read it back as the SDK's type. */
function elicitationResult(value: unknown): ElicitationResult {
  const parsed = resultSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error('The MCP form answer has an unexpected shape')
  }
  return parsed.data
}

function fromPresentation(presentation: AcpRequestPresentation): ClaudeElicitationForm {
  return {
    body: presentation.body,
    reply: (response) => elicitationResult(presentation.reply(response))
  }
}

function hasFields(schema: Record<string, unknown> | undefined): boolean {
  const properties = schema?.properties
  return (
    typeof properties === 'object' &&
    properties !== null &&
    !Array.isArray(properties) &&
    Object.keys(properties).length > 0
  )
}

/** A form with no fields only asks the person to say yes or no, as Claude's permission display does. */
function confirmForm(request: ElicitationRequest): ClaudeElicitationForm {
  const asker = request.displayName ?? request.serverName
  const message = request.message.trim()
  const description = request.description?.trim() || message
  return {
    body: {
      kind: 'approval',
      title: request.title?.trim() || `${asker} is asking for your OK`,
      displayName: asker,
      ...(description ? { description } : {}),
      // The MCP server asked the person; another agent must not answer for them.
      personOnly: true,
      detail: description === message ? null : message || null,
      options: [
        { id: CONFIRM_ACCEPT_OPTION_ID, label: 'Accept', intent: 'allow_once' },
        {
          id: CONFIRM_DECLINE_OPTION_ID,
          label: 'Decline',
          intent: 'reject_once'
        }
      ],
      resolution: pendingAcpResolution
    },
    reply: (response: AgentSessionPromptResponse | null) => {
      if (response === null) {
        return { action: 'cancel' }
      }
      if (response.kind === 'option' && response.optionId === CONFIRM_ACCEPT_OPTION_ID) {
        return { action: 'accept', content: {} }
      }
      if (response.kind === 'option' && response.optionId === CONFIRM_DECLINE_OPTION_ID) {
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
      return fromPresentation(acpUrlElicitationPresentation(request))
    } catch {
      return null
    }
  }
  if (!hasFields(request.requestedSchema)) {
    return confirmForm(request)
  }
  const params = {
    mode: 'form',
    message: request.message,
    requestedSchema: request.requestedSchema
  }
  let presentation: AcpRequestPresentation
  try {
    presentation = acpFormElicitationPresentation(params)
  } catch {
    return null
  }
  // Accepting a form whose required field the card cut off would send it incomplete.
  return acpFormShowsEveryRequiredField(params, presentation)
    ? fromPresentation(presentation)
    : null
}
