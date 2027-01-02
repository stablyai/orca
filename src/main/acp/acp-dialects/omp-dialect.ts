import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ToolCallContent, ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpCompactionReply, AcpDialect } from './acp-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'
import type { AcpModelCommandReply } from './acp-model-command-dialect'
import { ompAsyncInputSchema, ompToolBackgroundState, ompToolIdleWork } from './omp-idle-work'
import { OMP_CONTEXT_REPORT } from './omp-context-report'
import { ompFailureNotification, ompPromptFailure } from './omp-rate-limit'
import type { AgentSessionCompactionTokens } from '../../../shared/agent-session/conversation-context/agent-session-compaction'

// Read raw result text instead of the repeated command echo in content.
// Only timed foreground completion implies exit zero; service/background launches prove no exit.
const textBlockSchema = lazyZodSchema(() =>
  z.looseObject({ type: z.literal('text'), text: z.string() })
)
const promptErrorDataSchema = lazyZodSchema(() => z.looseObject({ details: z.string() }))
const busyDataSchema = lazyZodSchema(() => z.looseObject({ reason: z.literal('session_busy') }))
// "No model selected" is not one: a launch selector OMP never resolved says it too (modelNotSelected).
const SIGNED_OUT_DETAIL_PREFIXES = ['No API key found for ']
const CANCEL_CLEANUP_TIMED_OUT = 'ACP cancel cleanup timed out'
const toolResultSchema = lazyZodSchema(() =>
  z.looseObject({
    content: z.array(z.unknown()),
    details: z
      .looseObject({
        exitCode: z.number().int().safe().optional(),
        wallTimeMs: z.number().nonnegative().optional(),
        timedOut: z.unknown().optional(),
        signal: z.unknown().optional(),
        async: z.unknown().optional(),
        service: z.unknown().optional()
      })
      .optional()
  })
)

const writeInputSchema = lazyZodSchema(() =>
  z.looseObject({ rawInput: z.looseObject({ path: z.string().min(1) }) })
)
// OMP also writes to URLs (incl. local:/x), SQLite rows (db:table:key) and archive members (zip:path).
function isPlainFilePath(update: ToolCallUpdate): boolean {
  const path = writeInputSchema.safeParse(update).data?.rawInput.path
  return path !== undefined && /^(?:[a-z]:)?[^:]+$/i.test(path)
}

function contentText(block: ToolCallContent | undefined): string | undefined {
  return block?.type === 'content' && block.content.type === 'text' ? block.content.text : undefined
}

// Exit and timing notices already have dedicated row presentation.
function commandOutput(text: string, exitCode: number | undefined, timed: boolean): string {
  let output = text
  const exitNotice = `\n\nCommand exited with code ${exitCode}`
  if (exitCode !== undefined && output.endsWith(exitNotice)) {
    output = output.slice(0, -exitNotice.length)
  }
  return timed ? output.replace(/\n\nWall time: \d+(?:\.\d+)? seconds$/u, '') : output
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const echo = contentText(update.content?.[0])
  if (!echo?.startsWith('$ ')) {
    return update
  }
  const parsed = toolResultSchema.safeParse(update.rawOutput)
  if (
    parsed.success &&
    (['exitCode', 'exit_code', 'stdout', 'stderr', 'output_for_prompt'].some(
      (key) => parsed.data[key] !== undefined
    ) ||
      parsed.data.signal != null ||
      parsed.data.timed_out === true)
  ) {
    return update
  }
  const texts = parsed.success
    ? parsed.data.content.flatMap((block) => textBlockSchema.safeParse(block).data?.text ?? [])
    : []
  if (texts.includes(echo)) {
    return update
  }
  // Retain non-output content while moving the raw result text to stdout.
  const content = (update.content ?? []).slice(1).filter((block) => {
    const text = contentText(block)
    return text === undefined || !texts.includes(text)
  })
  if (!parsed.success) {
    return { ...update, content }
  }
  const details = parsed.data.details
  const stdout = commandOutput(
    texts.join('\n'),
    details?.exitCode,
    details?.wallTimeMs !== undefined
  )
  const exitCode =
    details?.exitCode ??
    (update.status === 'completed' &&
    details?.wallTimeMs !== undefined &&
    details?.timedOut !== true &&
    (details?.signal === undefined || details.signal === null) &&
    details?.async === undefined &&
    details?.service === undefined &&
    !ompAsyncInputSchema.safeParse(update.rawInput).success
      ? 0
      : undefined)
  return {
    ...update,
    content,
    rawOutput: { ...parsed.data, stdout, ...(exitCode === undefined ? {} : { exitCode }) }
  }
}

// OMP reports compaction failure, no-ops and refused arguments in a normally completed turn's reply.
const COMPACTION_FAILED = /\bcompaction failed\b|\bdoes not take focus instructions\b/i
const COMPACTION_NOOP = /\b(?:nothing to compact|already compacted)\b/i

function compactionReply(text: string): AcpCompactionReply | undefined {
  const reply = text.trim()
  if (!COMPACTION_FAILED.test(reply)) {
    return undefined
  }
  return COMPACTION_NOOP.test(reply)
    ? { outcome: 'skipped', detail: reply.replace(/^compaction failed:\s*/i, '') }
    : { outcome: 'failed', detail: reply }
}

// `/compact` (builtin-lifecycle.ts) replies "Compaction complete. Tokens: <before> -> <after> (saved <n>)."
const COMPACTED_TOKENS = /^Compaction complete\. Tokens: (\d+) -> (\d+) /

function compactionReplyTokens(reply: string): AgentSessionCompactionTokens | undefined {
  const tokens = COMPACTED_TOKENS.exec(reply.trim())
  return tokens ? { tokensBefore: Number(tokens[1]), tokensAfter: Number(tokens[2]) } : undefined
}

// `/model` (builtin-modes.ts) says "Model set to p/id." only after the model and any :level apply.
const MODEL_SET = /^Model set to (\S+)\.$/
const UNKNOWN_MODEL = /^Unknown model: /

function modelCommandReply(text: string): AcpModelCommandReply {
  const reply = text.trim()
  const applied = MODEL_SET.exec(reply)?.[1]
  if (applied) {
    return { applied }
  }
  if (/\bNo API key\b/.test(reply)) {
    return { refused: 'notSignedIn', detail: reply }
  }
  // A failure after the switch still says "Failed to set model"; the value stays unapplied.
  // OMP reads models.yml only at session/new, so "Unknown model" may name a model added since.
  return {
    refused: 'modelUnavailable',
    detail: reply,
    ...(UNKNOWN_MODEL.test(reply) ? { unlisted: true as const } : {})
  }
}

function errorDetails(error: AcpAgentError): string | undefined {
  return error.code === -32603
    ? promptErrorDataSchema.safeParse(error.data).data?.details
    : undefined
}

/** Pi's prompt failure when the model has no key; Auggie, built on Pi too, fails a signed-out prompt so. */
export function reportsNoApiKey(error: AcpAgentError): boolean {
  const details = errorDetails(error)
  return (
    details !== undefined && SIGNED_OUT_DETAIL_PREFIXES.some((prefix) => details.startsWith(prefix))
  )
}

const MODEL_NOT_RESTORED = 'Could not restore model '
const NO_API_KEY_FOR = /\bNo API key(?: found)? for (\S+)/
// A saved selector may pin an upstream and a thinking level (`id@upstream:high`); `:free` is part of the id.
const SAVED_MODEL_QUALIFIERS =
  /^(?:@[^:]+)?(?::(?:off|auto|minimal|low|medium|high|xhigh|max|persistent))?$/

function sameProvider(modelId: string, provider: string): boolean {
  return modelId.toLowerCase().startsWith(`${provider.toLowerCase()}/`)
}

// session/load fails alike for a signed-out provider and a removed model; when `provider/` is
// absent from the replacement list, `/model` on the replacement session tells them apart.
const savedModelMayReturn: AcpDialect['savedModelMayReturn'] = async (
  error,
  listed,
  picked,
  probe
) => {
  const details = errorDetails(error)
  if (!details?.startsWith(MODEL_NOT_RESTORED)) {
    return undefined
  }
  const saved = details.slice(MODEL_NOT_RESTORED.length).trim()
  const provider = saved.split('/', 1)[0]
  if (listed.some((id) => sameProvider(id, provider))) {
    const savedLower = saved.toLowerCase()
    return listed.some(
      (id) =>
        savedLower.startsWith(id.toLowerCase()) &&
        SAVED_MODEL_QUALIFIERS.test(saved.slice(id.length))
    )
      ? 'keep'
      : undefined
  }
  // Picking a listed model from another provider is the user's choice to go on there.
  if (picked !== undefined && listed.includes(picked)) {
    return undefined
  }
  if (probe && saved.includes('/') && !/\s/.test(saved)) {
    const probed = await probe(saved)
    if (probed === 'inconclusive') {
      return 'keep'
    }
    if (probed) {
      if ('applied' in probed) {
        return 'keep'
      }
      if (probed.refused === 'notSignedIn') {
        const named = NO_API_KEY_FOR.exec(probed.detail)?.[1]?.replace(/^["']|["'.:,;]+$/g, '')
        return !named || !named.includes('/') || sameProvider(named, provider)
          ? 'signedOut'
          : 'keep'
      }
      // Only an explicit "Unknown model" with another working provider proves the model is gone.
      return probed.unlisted && listed.length > 0 ? undefined : 'keep'
    }
  }
  return 'signedOut'
}

export const OMP_ACP_DIALECT: AcpDialect = {
  // OMP 18.12.6+ advertises `_meta.steering.supported`; older supported versions stay queue-only.
  sessionSteering: { ...ACP_EXTENSION_SESSION_STEERING, live: true },
  // OMP resolves any thinking level against the selected model (model-controls.ts setThinkingLevel).
  clampsUnlistedEffort: true,
  // OMP offers its `ask` tool and extension dialogs only to clients that answer forms.
  clientCapabilities: { elicitation: { form: {} } },
  planEndsReply: true,
  // OMP's ACP plan is its todo list, sent whole on each change and emptied on auto-clear.
  structuredPlanTasks: true,
  normalizeToolUpdate,
  // A file `write` ({path, content}) sends no diff block, so it renders as Claude's Write.
  // Edits keep their name: OMP sends their diffs itself, except for files over its snapshot cap.
  toolName: (update) => (update.name === 'write' && isPlainFilePath(update) ? 'Write' : undefined),
  toolIdleWork: ompToolIdleWork,
  toolBackgroundState: ompToolBackgroundState,
  promptBusy: (error) => error.code === -32003 && busyDataSchema.safeParse(error.data).success,
  compactionReply,
  compactionReplyTokens,
  contextReport: OMP_CONTEXT_REPORT,
  // Skills arrive as `skill:<name>` when `skills.enableSkillCommands` is enabled.
  skillDescription: ({ name, description }) =>
    name.startsWith('skill:') && name.length > 'skill:'.length ? (description ?? '') : null,
  modelCommand: {
    // #setModelById (acp-agent.ts) takes listed provider/id values only.
    refusedByOption: (error) => errorDetails(error)?.startsWith('Unknown ACP model: ') === true,
    // A launch selector OMP deferred and never resolved leaves the session without a model.
    noModel: (error) => errorDetails(error)?.startsWith('No model selected.') === true,
    // Checked against published packages: 18.1.8's `/model` matches ids, 18.1.9's resolves roles.
    resolvesSelectorsFrom: '18.1.9',
    // 19.3.0 awaits provider discovery before session/new answers, so "Unknown model" is authoritative.
    probesSavedModelFrom: '19.3.0',
    text: (value) => `/model ${value}`,
    reply: modelCommandReply
  },
  notification: ompFailureNotification,
  promptFailure: ompPromptFailure,
  authenticationRequired: reportsNoApiKey,
  savedModelMayReturn,
  // A timed-out cancel cleanup closes the session; later prompts get "Unsupported ACP session".
  sessionLost: (error, sessionId) => {
    const details = errorDetails(error)
    return (
      details === CANCEL_CLEANUP_TIMED_OUT || details === `Unsupported ACP session: ${sessionId}`
    )
  }
}
