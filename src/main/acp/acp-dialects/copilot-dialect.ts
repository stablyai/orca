import { z } from 'zod'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { editFilesFromToolPair } from '#shared/native-chat/tools/native-chat-edit-normalize'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { MAX_PRESERVED_EDIT_INPUT_BYTES } from '../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { jsonBytes } from '../../native-chat/agent-session-wire/publication/history/json-string-shortening'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import {
  ACP_FORM_ELICITATION_METHOD,
  acpFormElicitationPresentation
} from '../requests/acp-form-elicitation'
import { isAcpUrlElicitation } from '../requests/acp-url-elicitation'
import type { AcpDialect } from './acp-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'

const copilotToolResultSchema = lazyZodSchema(() =>
  z.looseObject({
    content: z.string(),
    contents: z
      .array(z.looseObject({ type: z.string(), exitCode: z.number().int().optional() }))
      .optional()
  })
)

const SHELL_EXIT_TRAILER = /\n?<shellId: [^>\n]+ completed with exit code -?\d+>\s*$/u

// Results arrive as { content, detailedContent, contents } and repeat `content` as a text block.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const result = copilotToolResultSchema.safeParse(update.rawOutput).data
  if (!result) {
    return update
  }
  const exitCode = result.contents?.find((entry) => entry.type === 'shell_exit')?.exitCode
  const stdout =
    exitCode === undefined ? result.content : result.content.replace(SHELL_EXIT_TRAILER, '')
  return {
    ...update,
    rawOutput: { stdout, ...(exitCode === undefined ? {} : { exitCode }) },
    content: update.content?.filter(
      (block) =>
        !(
          block.type === 'content' &&
          block.content.type === 'text' &&
          block.content.text === result.content
        )
    )
  }
}

// apply_patch is titled by its bare name, so a patch input Orca reads already renders as the edit
// card; the completion's diffs are the same edits rebuilt from the result's git diff. A cut patch
// stops rendering, so only one every client receives whole may stand in for the diffs.
function diffRepeatsCall(call: AgentJournalToolCallItem, diffCount: number): boolean {
  if (
    call.name !== 'apply_patch' ||
    (typeof call.input === 'string' && call.input.length > MAX_PRESERVED_EDIT_INPUT_BYTES) ||
    jsonBytes(call.input) > MAX_PRESERVED_EDIT_INPUT_BYTES
  ) {
    return false
  }
  const files = editFilesFromToolPair({ name: call.name, input: call.input, state: call.state })
  // A Delete File section has no body, so only the diff shows the removed lines. A patch naming
  // fewer files than the diffs was read differently than applied; its diffs carry the rest.
  return Boolean(
    files &&
    new Set(files.map((file) => file.path)).size >= diffCount &&
    !files.some((file) => file.changeKind === 'deleted' && file.lines.length === 0)
  )
}

// Copilot lists skills among its commands, each with this input hint whatever its own.
const SKILL_INPUT_HINT = 'instructions for the skill'

const COPILOT_AGENT_MODE_ID = 'https://agentclientprotocol.com/protocol/session-modes#agent'
const COPILOT_PLAN_MODE_ID = 'https://agentclientprotocol.com/protocol/session-modes#plan'

export const COPILOT_ACP_DIALECT: AcpDialect = {
  // Copilot CLI 1.0.125+ advertises `_meta.steering.supported`; older supported CLIs stay queue-only.
  sessionSteering: { ...ACP_EXTENSION_SESSION_STEERING, live: true },
  requiresModelWrite: true,
  // Copilot reports reasoning_effort only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand',
  contextWindowConfigId: 'contextTier',
  permissionConfig: { category: 'permissions', defaultId: 'allow_all' },
  interactionModes: { default: COPILOT_AGENT_MODE_ID, plan: COPILOT_PLAN_MODE_ID },
  // Copilot registers ask_user only when initialize advertises form elicitation.
  clientCapabilities: { elicitation: { form: {} } },
  // ask_user tells the model its choice fields also take a typed answer.
  request: (method, params) =>
    method === ACP_FORM_ELICITATION_METHOD && !isAcpUrlElicitation(params)
      ? acpFormElicitationPresentation(params, { writeIns: true })
      : undefined,
  normalizeToolUpdate,
  diffRepeatsCall,
  skillDescription: ({ description, input }) =>
    input?.hint === SKILL_INPUT_HINT ? description : null,
  // These switch Copilot to approving everything itself, behind the chat's permission mode.
  withheldCommands: ['allow-all', 'permissions', 'autopilot']
}
