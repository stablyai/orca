import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { cancelledJournalPromptBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import {
  codexApprovalItem,
  codexPromptIdentity,
  codexQuestionItems
} from '../prompts/codex-structured-prompt-items'
import '../prompts/codex-structured-prompt-replies'
import {
  CODEX_MCP_ELICITATION_METHOD,
  CODEX_USER_INPUT_METHOD
} from '../prompts/codex-prompt-registry'
import { codexMcpFormPresentation } from '../prompts/codex-mcp-form-elicitation'
import type {
  CodexJournalTranslationAdmission,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'
import { MAX_CODEX_PENDING_PROMPTS } from './codex-structured-journal-limits'
import {
  admitCodexLifecycleItems,
  appendCodexLifecycleItem,
  appendCodexLifecycleMutations,
  publishCodexLifecycle
} from './codex-structured-journal-sink'
import type { CodexPendingJournalPrompt } from './codex-structured-journal-settlement'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import '../../../native-chat/agent-session-journal/writing/journal-row-builders'
import { journalLifecycleItemMutation } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'

type CodexGroupedPendingJournalPrompt = CodexPendingJournalPrompt & { promptKey: string }

export class CodexJournalPrompts {
  readonly pending = new Map<string, CodexGroupedPendingJournalPrompt>()

  constructor(
    private readonly deps: Pick<CodexJournalTranslatorDeps, 'sink' | 'bindPromptItemId'> & {
      attributionFor: CodexRowAttribution
    },
    private readonly detailFor: (threadId: string, itemId: string) => string | null,
    private readonly activeTurn: (threadId: string) => string | null
  ) {}

  handle(event: {
    threadId: string
    method: string
    params: unknown
    codexItemId: string
    promptKey: string
  }): CodexJournalTranslationAdmission {
    const turnId = readCodexTurnId(event.params) ?? this.activeTurn(event.threadId)
    if (event.method === CODEX_USER_INPUT_METHOD) {
      const questions = codexQuestionItems({
        threadId: event.threadId,
        promptKey: event.promptKey,
        params: event.params
      })
      const promptItems = questions.map(({ identity, body }) => ({ identity, body }))
      const admission = this.admit(event, turnId, promptItems)
      if (!admission.accepted) {
        return admission
      }
      for (const question of promptItems) {
        const itemId = agentJournalItemKey(question.identity)
        this.pending.set(itemId, {
          threadId: event.threadId,
          turnId,
          promptKey: event.promptKey,
          identity: question.identity,
          body: question.body
        })
        const trimAdmission = this.trim()
        if (!trimAdmission.accepted) {
          return trimAdmission
        }
        this.deps.bindPromptItemId?.(itemId, event.threadId, event.promptKey, turnId)
      }
      return CODEX_JOURNAL_ADMITTED
    }
    const identity = codexPromptIdentity({
      threadId: event.threadId,
      promptKey: event.promptKey
    })
    const form =
      event.method === CODEX_MCP_ELICITATION_METHOD ? codexMcpFormPresentation(event.params) : null
    const body =
      form?.body ??
      codexApprovalItem({
        method: event.method,
        params: event.params,
        detail: this.detailFor(event.threadId, event.codexItemId)
      })
    const admission = this.admit(event, turnId, [{ identity, body }])
    if (!admission.accepted) {
      return admission
    }
    const itemId = agentJournalItemKey(identity)
    this.pending.set(itemId, {
      threadId: event.threadId,
      turnId,
      promptKey: event.promptKey,
      identity,
      body
    })
    const trimAdmission = this.trim()
    if (!trimAdmission.accepted) {
      return trimAdmission
    }
    this.deps.bindPromptItemId?.(itemId, event.threadId, event.promptKey, turnId)
    return CODEX_JOURNAL_ADMITTED
  }

  resolve(journalItemId: string): void {
    this.pending.delete(journalItemId)
  }

  cancel(journalItemId: string): CodexJournalTranslationAdmission {
    const selected = this.pending.get(journalItemId)
    if (!selected) {
      return CODEX_JOURNAL_ADMITTED
    }
    const group = [...this.pending].filter(
      ([, prompt]) =>
        prompt.threadId === selected.threadId &&
        prompt.turnId === selected.turnId &&
        prompt.promptKey === selected.promptKey
    )
    const mutations = group.flatMap(([, prompt]) => {
      const body = cancelledJournalPromptBody(prompt.body, 'dismissed')
      const producer = this.deps.attributionFor(prompt.threadId, prompt.turnId)
      return body ? [journalLifecycleItemMutation(producer, prompt.identity, body)] : []
    })
    const admission = appendCodexLifecycleMutations(
      this.deps.sink,
      `prompt-cancelled:${encodeURIComponent(selected.threadId)}:${encodeURIComponent(
        selected.promptKey
      )}:${encodeURIComponent(selected.turnId ?? 'unbound')}`,
      mutations
    )
    if (admission.accepted) {
      for (const [itemId] of group) {
        this.pending.delete(itemId)
      }
    }
    return admission
  }

  tombstone(
    settlementId: string,
    identities: readonly AgentJournalItemIdentity[]
  ): CodexJournalTranslationAdmission {
    return appendCodexLifecycleMutations(
      this.deps.sink,
      settlementId,
      identities.map((identity) => ({ kind: 'tombstone' as const, identity }))
    )
  }

  dispose(): void {
    this.pending.clear()
  }

  private admit(
    event: { method: string; threadId: string; promptKey: string },
    turnId: string | null,
    items: readonly Pick<CodexPendingJournalPrompt, 'identity' | 'body'>[]
  ): CodexJournalTranslationAdmission {
    return admitCodexLifecycleItems(
      this.deps.sink,
      `prompt:${encodeURIComponent(event.method)}:${encodeURIComponent(
        event.threadId
      )}:${encodeURIComponent(event.promptKey)}`,
      items,
      this.deps.attributionFor(event.threadId, turnId)
    )
  }

  private trim(): CodexJournalTranslationAdmission {
    while (this.pending.size > MAX_CODEX_PENDING_PROMPTS) {
      const oldest = this.pending.keys().next().value
      if (typeof oldest !== 'string') {
        break
      }
      const evicted = this.pending.get(oldest)
      if (evicted) {
        const cancelled = cancelledJournalPromptBody(evicted.body, 'superseded')
        if (cancelled) {
          const admission = appendCodexLifecycleItem(
            this.deps.sink,
            evicted.identity,
            cancelled,
            this.deps.attributionFor(evicted.threadId, evicted.turnId)
          )
          if (!admission.accepted) {
            return admission
          }
          const published = publishCodexLifecycle(this.deps.sink)
          if (!published.accepted) {
            return published
          }
        }
      }
      this.pending.delete(oldest)
    }
    return CODEX_JOURNAL_ADMITTED
  }
}
