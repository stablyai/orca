import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import { AcpAgentError } from '../acp/transport/acp-errors'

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
