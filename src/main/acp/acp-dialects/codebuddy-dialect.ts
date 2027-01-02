import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { terminalSafe } from '#shared/terminal/output/terminal-safe-text'
import type { AgentJournalPlanApprovalSubject } from '#shared/agent-session/journal/agent-session-journal-approval-subject'
import { boundJournalPromptText } from '../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import type { AcpDialect, AcpListedModelChoice } from './acp-dialect'

const effortOptionsSchema = lazyZodSchema(() =>
  z.array(z.object({ value: z.string().min(1), name: z.string().min(1) })).min(1)
)
const toolMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({ 'codebuddy.ai/toolName': z.string().min(1) })
  })
)
const planMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    'codebuddy.ai/plan': z.string(),
    'codebuddy.ai/planFilePath': z.string().optional().catch(undefined)
  })
)
const shellResponseSchema = lazyZodSchema(() =>
  z.looseObject({
    rawOutput: z.looseObject({ type: z.literal('text'), text: z.string() }),
    _meta: z.looseObject({
      'codebuddy.ai/toolName': z.literal('Bash'),
      'codebuddy.ai/rawResponse': z.looseObject({ exitCode: z.number().int() })
    })
  })
)
const skillMetaSchema = lazyZodSchema(() =>
  z.looseObject({ _meta: z.looseObject({ type: z.literal('skill') }) })
)
const steerReplySchema = lazyZodSchema(() => z.looseObject({ steered: z.boolean() }))

const SHELL_TAIL = /\nExit Code: -?\d+\nSignal: [^\n]*$/u
const STDOUT = 'Stdout: '
const STDERR = '\nStderr: '
const EMPTY_STREAM = '(empty)'

function shellStream(text: string): string {
  const stream = text.replaceAll('\r\n', '\n').trimEnd()
  return stream === EMPTY_STREAM ? '' : stream
}

function shellStreams(text: string): { stdout: string; stderr: string } | null {
  const tail = SHELL_TAIL.exec(text)
  const head = tail ? text.slice(0, tail.index) : ''
  const split = head.lastIndexOf(STDERR)
  if (!head.startsWith(STDOUT) || split === -1) {
    return null
  }
  return {
    stdout: shellStream(head.slice(STDOUT.length, split)),
    stderr: shellStream(head.slice(split + STDERR.length))
  }
}

// While a call's arguments stream, each update carries the newest JSON piece as text, with no
// status or output yet.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  if (update.status === undefined && update.rawOutput === undefined && update.content) {
    const { content: _arguments, ...rest } = update
    return rest
  }
  const shell = shellResponseSchema.safeParse(update).data
  const streams = shell ? shellStreams(shell.rawOutput.text) : null
  if (!shell || !streams) {
    return update
  }
  // A Bash result is one text record (`Stdout: …\nStderr: …\nExit Code: N\nSignal: …`), repeated
  // as a text block when the call fails, and reported completed whatever its exit code.
  const { exitCode } = shell._meta['codebuddy.ai/rawResponse']
  return {
    ...update,
    status: exitCode === 0 ? update.status : 'failed',
    rawOutput: {
      stdout: streams.stdout,
      ...(streams.stderr ? { stderr: streams.stderr } : {}),
      exitCode
    },
    content: update.content?.filter(
      (block) => !(block.type === 'content' && block.content.type === 'text')
    )
  }
}

// Bounded first, so an oversized plan cannot stall the escape scan.
function planPromptText(value = ''): string {
  return terminalSafe(boundJournalPromptText(value)).trim()
}

// An ExitPlanMode request's arguments hold no plan; CodeBuddy attaches the plan file's text.
function planApproval({ _meta }: ToolCallUpdate): AgentJournalPlanApprovalSubject | undefined {
  const plan = planMetaSchema.safeParse(_meta).data
  const text = planPromptText(plan?.['codebuddy.ai/plan'])
  const filePath = planPromptText(plan?.['codebuddy.ai/planFilePath'])
  return text ? { kind: 'plan', text, ...(filePath ? { filePath } : {}) } : undefined
}

const PAID_SUFFIX = '-paid'
const BARE_CREDITS_MULTIPLIER = /^x\d+(?:\.\d+)?$/u

function normalizeCreditDescription(description: string | undefined): string | undefined {
  if (!description) {
    return description
  }
  const trimmed = description.trim()
  return BARE_CREDITS_MULTIPLIER.test(trimmed) ? `${trimmed} credits` : description
}

// CodeBuddy injects `<freeId>-paid` fallback models alongside `<freeId>` with inconsistent casing
// and missing `credits` suffixes. Unify paired labels and clearly mark the paid fallback.
function normalizeCodebuddyModels(models: readonly AcpListedModelChoice[]): AcpListedModelChoice[] {
  const baseById = new Map<string, AcpListedModelChoice>()
  for (const model of models) {
    if (!model.id.endsWith(PAID_SUFFIX)) {
      baseById.set(model.id, model)
    }
  }
  return models.map((model) => {
    const description = normalizeCreditDescription(model.description)
    const baseId = model.id.endsWith(PAID_SUFFIX)
      ? model.id.slice(0, -PAID_SUFFIX.length)
      : undefined
    const base = baseId ? baseById.get(baseId) : undefined
    const label = base ? `${base.label} (Paid fallback)` : model.label
    if (label === model.label && description === model.description) {
      return model
    }
    return {
      ...model,
      label,
      ...(description !== undefined ? { description } : {})
    }
  })
}

export const CODEBUDDY_ACP_DIALECT: AcpDialect = {
  normalizeModels: normalizeCodebuddyModels,
  // `session/steer` arrived in 2.134.0, and initialize reports neither it nor a version.
  sessionSteering: {
    live: true,
    probe: async (connection) => (await connection.probeSteerSession?.()) === true,
    steer: async (connection, _sessionId, { prompt, clientMessageId }) => {
      if (!connection.steerSession) {
        return 'turnEndRequired'
      }
      try {
        const reply = steerReplySchema.safeParse(
          await connection.steerSession(prompt, clientMessageId)
        )
        if (!reply.success) {
          return undefined
        }
        // It refuses slash commands, and anything while it compacts, though its turn runs on.
        return reply.data.steered ? 'injected' : 'turnEndRequired'
      } catch (error) {
        if (error instanceof AcpAgentError) {
          return 'turnEndRequired'
        }
        throw error
      }
    }
  },
  modelEfforts: (model, hasModelOption) => {
    // Only a config switch returns the new thought_level menu before a send sets its effort.
    if (!hasModelOption) {
      return undefined
    }
    const options = effortOptionsSchema.safeParse(model._meta?.effortOptions).data
    if (!options) {
      return undefined
    }
    // The ACP list omits CLI levels and live switches such as Off. Keep saved picks and CLI menus.
    return {
      efforts: [],
      effortsKnown: false,
      chatEfforts: options.map(({ value, name }) => ({ value, label: name }))
    }
  },
  normalizeToolUpdate,
  // Titles carry the call's input (`` `ls` ``); the tool itself is in `_meta`.
  toolName: (update) => toolMetaSchema.safeParse(update).data?._meta['codebuddy.ai/toolName'],
  planApproval,
  skillDescription: (command) =>
    skillMetaSchema.safeParse(command).success ? command.description : null,
  // A finished background command starts a turn of its own to report it.
  reactiveWakeups: true,
  // Each switches CodeBuddy to a new session under the chat's transcript.
  withheldCommands: ['clear', 'new', 'fork', 'branch']
}
