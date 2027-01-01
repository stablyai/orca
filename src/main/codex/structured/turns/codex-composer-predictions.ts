import { isNoPredictionReply } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-prompt'
import { isCodexMethodRefusal } from '../../app-server/codex-app-server-request-error'
import {
  readCodexTurnId,
  readCodexTurnStatus
} from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readPromptSuggestionText } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-prompt-suggestion-text'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

import type {
  PredictionCapability,
  PredictionSource
} from '../../../native-chat/prompt-suggestions/session-prediction'

const NO_PREDICTION = 'NO_PREDICTION'
// Codex bounds a sample at 30 s itself; this only covers a reply that never comes.
const SAMPLE_TIMEOUT_MS = 45_000

const PREDICTION_PROMPT = [
  'Do not call any tools and do not continue the task.',
  'Write the message the user is most likely to send you next, worded the way they write to',
  'you: a short, direct request of at most 20 words. Prefer a concrete next step that follows',
  'from your last reply. Reply with only that message, no quotes or preamble.',
  `Reply ${NO_PREDICTION} only if the user has said they are done.`
].join(' ')

type NotificationEvent = {
  sessionId: string
  threadId: string
  method: string
  params: unknown
}

function readSampleText(result: unknown): { id: string; text: string } | null {
  const { responseId, text } = readRecord(result)
  const suggestion = readPromptSuggestionText(text)
  if (typeof responseId !== 'string' || !suggestion || isNoPredictionReply(suggestion)) {
    return null
  }
  return { id: responseId, text: suggestion }
}

function isIdle(session: CodexSession): boolean {
  return !session.ended && !session.dispatchPending && (session.activeTurnIds?.size ?? 0) === 0
}

function sampleRoute(session: CodexSession) {
  const { appliedTurnOptions, reportedOptions } = session
  return {
    model: appliedTurnOptions?.model ?? reportedOptions.model,
    serviceTier: appliedTurnOptions?.serviceTier ?? reportedOptions.serviceTier,
    canEstimate:
      session.modelProvider === 'openai' &&
      session.modelProviderDefaultEndpoint === true &&
      reportedOptions.serviceTierKnown === true
  }
}

function sampleUsage(
  route: ReturnType<typeof sampleRoute>,
  result: Record<string, unknown>,
  estimate: CodexStructuredSessionAdapterDeps['estimateSampleCostUsd']
) {
  const usage = readRecord(result.usage ?? result.tokenUsage ?? result)
  const count = (n: unknown) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
  const input = count(usage.inputTokens)
  const cached = count(usage.cachedInputTokens)
  const output = count(usage.outputTokens)
  const { serviceTier } = route
  const model = result.model === undefined ? route.model : result.model
  let cost: number | null = null
  if (
    estimate &&
    route.canEstimate &&
    (!serviceTier || ['default', 'standard', 'fast', 'priority'].includes(serviceTier)) &&
    typeof model === 'string' &&
    input !== undefined &&
    cached !== undefined &&
    input >= cached &&
    output !== undefined
  ) {
    cost = estimate({
      model,
      serviceTier,
      inputTokens: input,
      cachedInputTokens: cached,
      outputTokens: output
    })
  }
  return {
    // Codex includes cached and reasoning tokens in its input and output totals.
    input:
      input !== undefined && cached !== undefined && input >= cached ? input - cached : undefined,
    cacheRead: cached,
    cacheWrite: 0,
    output,
    cost: cost === null ? undefined : { total: cost, estimated: true as const },
    reasoningTokens: count(usage.reasoningOutputTokens)
  }
}

type LiveTurn = { id: string; cancel?: () => void }

/** Only a live notification can offer a turn. Its journal commit owns dispatch. */
export class CodexComposerPredictions {
  private readonly finished = new WeakMap<CodexSession, LiveTurn>()
  private readonly unsupported = new WeakSet<CodexSession['connection']>()

  constructor(
    private readonly sessions: ReadonlyMap<string, CodexSession>,
    private readonly deps: () => Pick<
      CodexStructuredSessionAdapterDeps,
      'promptSuggestions' | 'estimateSampleCostUsd'
    >
  ) {}

  observe(session: CodexSession, event: NotificationEvent): void {
    if (event.threadId !== session.threadId) {
      return
    }
    if (event.method === 'turn/started') {
      this.finished.get(session)?.cancel?.()
      this.finished.delete(session)
      session.events?.setPromptSuggestion?.(null)
      return
    }
    if (event.method === 'turn/completed' && readCodexTurnStatus(event.params) === 'completed') {
      const id = readCodexTurnId(event.params)
      if (id && this.finished.get(session)?.id !== id && this.deps().promptSuggestions?.()) {
        this.finished.set(session, { id })
      }
    }
  }

  capability = async (source: PredictionSource): Promise<PredictionCapability> => {
    const session = this.sessions.get(source.sessionId)
    const turn = session && this.finished.get(session)
    if (
      !session ||
      !turn ||
      turn.id !== source.turnId ||
      this.unsupported.has(session.connection)
    ) {
      return { kind: 'blocked' }
    }
    const current = () =>
      this.sessions.get(source.sessionId) === session &&
      session.fence === source.fence &&
      this.finished.get(session) === turn &&
      this.deps().promptSuggestions?.() === true &&
      !session.goalActive &&
      session.goalTurnId !== turn.id &&
      isIdle(session)
    return {
      kind: 'native',
      provider: 'codex',
      model: sampleRoute(session).model ?? source.model,
      effort: 'low',
      current,
      sample: (signal) => this.sample(session, turn, signal)
    }
  }

  private async sample(session: CodexSession, turn: LiveTurn, signal: AbortSignal) {
    const { connection } = session
    const cancel = () => {
      turn.cancel?.()
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const route = sampleRoute(session)
      const result = await connection.request(
        'thread/sample',
        {
          threadId: session.threadId,
          expectedTurnId: turn.id,
          prompt: PREDICTION_PROMPT,
          effort: 'low',
          threadSource: 'composer_predictions',
          turnTrigger: 'composer_predictions',
          responsesapiClientMetadata: { generation_trigger: 'composer_prediction' }
        },
        {
          timeoutMs: SAMPLE_TIMEOUT_MS,
          onRequestId: (requestId) => {
            turn.cancel = () => {
              turn.cancel = undefined
              void connection.request('thread/sample/cancel', { requestId }).catch(() => {})
            }
            if (signal.aborted || this.finished.get(session) !== turn) {
              cancel()
            }
          }
        }
      )
      const raw = readRecord(result)
      return {
        provider: 'codex',
        model: typeof raw.model === 'string' ? raw.model : undefined,
        text: readSampleText(result)?.text,
        usage: sampleUsage(route, raw, this.deps().estimateSampleCostUsd)
      }
    } catch (error) {
      if (isCodexMethodRefusal(error)) {
        this.unsupported.add(connection)
      }
      return null
    } finally {
      signal.removeEventListener('abort', cancel)
      turn.cancel = undefined
    }
  }
}
