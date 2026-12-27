import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { AcpDialect, AcpRequestPresentation } from '../acp/acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../acp/generated/acp-protocol.generated'
import { readAcpPermissionRequest } from '../acp/protocol/acp-permission-requests'
import { acpPermissionPresentation } from '../acp/requests/acp-timeline-requests'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { MAX_PRESERVED_EDIT_INPUT_BYTES } from '../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { jsonBytes } from '../native-chat/agent-session-wire/publication/history/json-string-shortening'

const steerMethod = 'mcode/session/steer'
const extensions = lazyZodSchema(() => z.object({ methods: z.array(z.string()) }))
const steered = lazyZodSchema(() => z.object({ mode: z.literal('steered') }))
const modelInfo = lazyZodSchema(() =>
  z.object({
    thinking: z.object({
      effortOptions: z.array(z.string().min(1)).optional(),
      defaultEffort: z.string().optional()
    })
  })
)

const patchDetails = lazyZodSchema(() => z.object({ details: z.object({ patch: z.string() }) }))

// Named as the edit tools whose input Orca reads, so new files join the chat's changed files too.
function toolName({ name }: ToolCallUpdate): string | undefined {
  return name === 'edit' ? 'Edit' : name === 'write' ? 'Write' : undefined
}

// mcode's diff texts start every line with its number; its patch has the plain lines.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const patch = patchDetails.safeParse(update.rawOutput).data?.details.patch
  if (!patch || !update.content?.some((block) => block.type === 'diff')) {
    return update
  }
  const lines = patch.slice(patch.search(/^@@ /m)).split('\n')
  const side = (sign: string) =>
    lines
      .filter((line) => line.startsWith(sign) || line.startsWith(' '))
      .map((line) => line.slice(1))
      .join('\n')
  return {
    ...update,
    content: update.content.map((block) =>
      block.type === 'diff' ? { ...block, oldText: side('-'), newText: side('+') } : block
    )
  }
}

// Inside run_code the title is only the model's own words; the input is the real call.
function approvalRequest(method: string, params: unknown): AcpRequestPresentation | undefined {
  const request =
    method === 'session/request_permission' ? readAcpPermissionRequest(params, () => {}) : null
  if (!request) {
    return undefined
  }
  const { toolCall } = request
  const { name, rawInput: input } = toolCall
  const words = toolCall.title?.replace(/^PTC: /, '')
  const named = Boolean(name) && isPlainRecord(input)
  const path = named ? (input.file_path ?? input.path) : undefined
  const about = named ? [path, words === name ? '' : words] : []
  return acpPermissionPresentation(
    { ...request, toolCall: { ...toolCall, title: named ? '' : words } },
    about.filter((line) => typeof line === 'string' && line !== '').join('\n'),
    undefined,
    MINIMAX_CODE_ACP_DIALECT
  )
}

export const MINIMAX_CODE_ACP_DIALECT: AcpDialect = {
  permissionConfig: { category: '_permission', defaultId: 'permissionMode' },
  interactionModes: { default: 'default', plan: 'plan', useSetMode: true },
  modelEfforts: (model) => {
    const thinking = modelInfo.safeParse(model._meta?.['minimax-code/model']).data?.thinking
    if (!thinking) {
      return undefined
    }
    const levels = thinking.effortOptions ?? []
    const fallback = thinking.defaultEffort
    return {
      efforts: levels.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) })),
      ...(fallback && levels.includes(fallback)
        ? { defaultEffort: fallback, declaredDefaultEffort: fallback }
        : {})
    }
  },
  toolName,
  normalizeToolUpdate,
  // Clients get only the head of a longer input, so its diff stays.
  diffRepeatsCall: ({ name, input }) =>
    name === 'Edit' && jsonBytes(input) <= MAX_PRESERVED_EDIT_INPUT_BYTES,
  request: approvalRequest,
  // mcode saves every answer as a rule: this chat's for "Allow once" and "Deny", every chat's for
  // "Always allow". The rule can cover a whole folder or more than the exact command.
  permissionOptionLabel: ({ optionId }, { kind }) => {
    const scope = kind === 'edit' ? 'edits in this folder' : 'similar in this chat'
    return optionId === 'allow-once'
      ? `Allow ${scope}`
      : optionId === 'deny'
        ? `Deny ${scope}`
        : optionId === 'allow-always'
          ? 'Always allow similar'
          : undefined
  },
  clientCapabilities: { elicitation: { form: {} }, plan: {} },
  structuredPlanTasks: true,
  steerMethod,
  sessionSteering: {
    live: true,
    injectsCommandsAsText: true,
    supported: ({ _meta }) =>
      extensions
        .safeParse(_meta?.['minimax-code/extensions'])
        .data?.methods.includes(steerMethod) === true,
    steer: async (connection, sessionId, { prompt, clientMessageId }) => {
      // The extension takes one text block. Keep attachments for a normal prompt.
      const [block] = prompt
      if (prompt.length !== 1 || block.type !== 'text') {
        return 'turnEndRequired'
      }
      try {
        const reply = await connection.requestExtension(steerMethod, {
          sessionId,
          text: block.text,
          clientRequestId: clientMessageId
        })
        // An invalid success reply must stay indeterminate, including for mail.
        steered.parse(reply)
        return 'injected'
      } catch (error) {
        if (error instanceof AcpAgentError) {
          return 'turnEndRequired'
        }
        throw error
      }
    }
  }
}
