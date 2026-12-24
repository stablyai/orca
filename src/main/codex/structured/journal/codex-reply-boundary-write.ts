import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentSessionReplyBoundaryBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import type { CodexThreadItem } from '../items/codex-thread-item-identity'
import { appendCodexLifecycleItem } from './codex-structured-journal-sink'
import type {
  CodexJournalTranslationAdmission,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'

type BoundaryDeps = Pick<CodexJournalTranslatorDeps, 'sink' | 'dispatchEchoes' | 'now'>

/** Completed words-only final answers per turn; the item cache drops the row at completion,
 *  so a later steered mail echo still needs to find the answer it must not fold away. */
const MAX_REMEMBERED_TURNS = 64
const MAX_WRITTEN = 256

const turnKey = (threadId: string, turnId: string | null): string =>
  JSON.stringify([threadId, turnId])

function rememberBounded(set: Set<string>, key: string, max: number): void {
  set.add(key)
  for (const oldest of set) {
    if (set.size <= max) {
      break
    }
    set.delete(oldest)
  }
}

function textOf(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Writes a reply boundary row when a steered mail echoes after the turn's completed final
 *  answer, keeping the answer a separate visible row instead of folding it into the wakeup. */
export class CodexReplyBoundaryWrites {
  private readonly answeredTurns = new Set<string>()
  private readonly written = new Set<string>()
  private attribution: CodexRowAttribution | null = null

  wireAttribution(attribution: CodexRowAttribution): void {
    this.attribution = attribution
  }

  /** A completed words-only `final_answer` message arms its turn for one steered wakeup. */
  noteCompletedAnswer(threadId: string, turnId: string | null, item: CodexThreadItem): void {
    if (!turnId || item.type !== 'agentMessage') {
      return
    }
    if (textOf(item, 'phase') !== 'final_answer' || textOf(item, 'text') === null) {
      return
    }
    rememberBounded(this.answeredTurns, turnKey(threadId, turnId), MAX_REMEMBERED_TURNS)
  }

  forgetTurn(threadId: string, turnId: string | null): void {
    if (!turnId) {
      return
    }
    const key = turnKey(threadId, turnId)
    this.answeredTurns.delete(key)
    for (const written of this.written) {
      if (written.startsWith(`${key}:`)) {
        this.written.delete(written)
      }
    }
  }

  clear(): void {
    this.answeredTurns.clear()
    this.written.clear()
  }

  /** Null when this echo is no boundary occasion; otherwise the boundary write's admission. */
  onSteeredEcho(input: {
    clientMessageId: string
    providerIdentity: AgentJournalItemIdentity
    deps: BoundaryDeps
  }): CodexJournalTranslationAdmission | null {
    const { providerIdentity: identity } = input
    if (identity.provider !== 'codex' || !input.deps.dispatchEchoes || !this.attribution) {
      return null
    }
    if (
      input.deps.dispatchEchoes.echoedVia(
        input.clientMessageId,
        identity.threadId,
        identity.turnId
      ) !== 'steer'
    ) {
      return null
    }
    if (!this.answeredTurns.has(turnKey(identity.threadId, identity.turnId))) {
      return null
    }
    const writeKey = `${turnKey(identity.threadId, identity.turnId)}:${input.clientMessageId}`
    if (this.written.has(writeKey)) {
      return CODEX_JOURNAL_ADMITTED
    }
    // Synthetic row outside the provider message ordinals: resume restores provider messages
    // only, so an ordinal here would collide the next assistant message onto this row.
    const boundaryIdentity: AgentJournalItemIdentity = {
      provider: 'orca',
      clientMessageId: `codex-reply-boundary:${JSON.stringify([
        identity.threadId,
        identity.turnId,
        input.clientMessageId
      ])}`
    }
    const body: AgentJournalItemBody = { kind: 'status', ...agentSessionReplyBoundaryBody() }
    const admission = appendCodexLifecycleItem(input.deps.sink, boundaryIdentity, body, {
      ...this.attribution(identity.threadId, identity.turnId),
      ...(input.deps.now ? { observedAt: input.deps.now() } : {})
    })
    if (admission.accepted) {
      rememberBounded(this.written, writeKey, MAX_WRITTEN)
      // The completed answer armed one steered wakeup; the accepted boundary spent it.
      this.answeredTurns.delete(turnKey(identity.threadId, identity.turnId))
    }
    return admission
  }
}
