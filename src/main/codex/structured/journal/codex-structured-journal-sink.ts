import { writeKeptSnapshotItem } from './codex-kept-replay'
import type { AgentJournalMcpApp } from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { hasAppData, mcpAppReferenceBytes } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { JournalRetainedOutput } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import { writeMcpAppRow } from '../../../native-chat/mcp-apps/mcp-app-row-write'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import { appResourceUri, type CodexMcpAppCapture } from '../mcp-apps/codex-mcp-apps'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import type { CodexThreadItem } from '../items/codex-thread-item-identity'
import type {
  AgentJournalItemBody,
  AgentJournalRowAttribution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  StructuredAgentSessionItemAppendOptions,
  StructuredAgentSessionItemCommitted,
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkAdmission
} from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { requiresTerminalSettlement } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-terminal-settlement'
import {
  journalLifecycleItemMutation,
  type JournalLifecycleIdentityMutationInput
} from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { CodexPendingJournalPrompt } from './codex-structured-journal-settlement'
import type { CodexGoalRowChoice } from './codex-goal-journal-identity'
import type {
  CodexJournalTranslationAdmission,
  CodexJournalItemNotification
} from './codex-structured-journal-contracts'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'
import { CODEX_TURN_ROW_KEPT_BYTES } from './codex-structured-journal-translation-turns'

const ADMITTED: StructuredAgentSessionSinkAdmission = { accepted: true }

export function appendCodexLifecycleMutations(
  sink: StructuredAgentSessionEventSink,
  settlementId: string,
  mutations: readonly JournalLifecycleIdentityMutationInput[]
): StructuredAgentSessionSinkAdmission {
  if (mutations.length === 0) {
    return ADMITTED
  }
  let admission: StructuredAgentSessionSinkAdmission = ADMITTED
  if (sink.tryAppendTransition) {
    // The writer revises turn rows at execution to preserve queued turn revisions.
    admission = sink.tryAppendTransition({
      steps: [
        {
          kind: 'settlement',
          settlementId,
          reservedBytes:
            Buffer.byteLength(JSON.stringify({ settlementId, mutations }), 'utf8') + 512,
          resolution: {
            kind: 'turn-revisions',
            mutations,
            keptBytes: CODEX_TURN_ROW_KEPT_BYTES
          }
        }
      ],
      lifecycle: true,
      // Publish below to coalesce with queued publications.
      publish: false
    })
  } else if (sink.tryAppendLifecycleBatch) {
    admission = sink.tryAppendLifecycleBatch(settlementId, mutations, { lifecycle: true })
  } else if (sink.appendLifecycleBatch) {
    admission = sink.appendLifecycleBatch(settlementId, mutations, { lifecycle: true }) ?? ADMITTED
  } else {
    for (const mutation of mutations) {
      if (mutation.kind === 'item') {
        const options = {
          lifecycle: true,
          ...mutation.linkage,
          turnScope: mutation.turnScope
        }
        if (sink.tryAppendItem) {
          admission = sink.tryAppendItem(mutation.identity, mutation.body, options)
        } else {
          sink.appendItem(mutation.identity, mutation.body, options)
        }
      } else if (sink.tryAppendTombstone) {
        admission = sink.tryAppendTombstone(mutation.identity, { lifecycle: true })
      } else {
        sink.appendTombstone(mutation.identity, { lifecycle: true })
      }
      if (!admission.accepted) {
        return admission
      }
    }
  }
  if (!admission.accepted) {
    return admission
  }
  return sink.tryPublish
    ? sink.tryPublish({ lifecycle: true })
    : (sink.publish({ lifecycle: true }), ADMITTED)
}

export function appendCodexItemAndPublish(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: StructuredAgentSessionItemAppendOptions,
  onCommitted?: StructuredAgentSessionItemCommitted
): StructuredAgentSessionSinkAdmission {
  const admission = sink.tryAppendItem
    ? sink.tryAppendItem(identity, body, options, onCommitted)
    : (sink.appendItem(identity, body, options, onCommitted), ADMITTED)
  if (!admission.accepted) {
    return admission
  }
  return sink.tryPublish ? sink.tryPublish() : (sink.publish(), ADMITTED)
}

function criticalAdmission(
  admission: StructuredAgentSessionSinkAdmission
): CodexJournalTranslationAdmission {
  return admission.accepted ? CODEX_JOURNAL_ADMITTED : admission
}

export function appendCodexLifecycleItem(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  /** observedAt overrides append time for a delayed first write. */
  attribution: AgentJournalRowAttribution & { observedAt?: number }
): CodexJournalTranslationAdmission {
  const options = { lifecycle: true, ...attribution }
  if (sink.tryAppendItem) {
    return criticalAdmission(sink.tryAppendItem(identity, body, options))
  }
  sink.appendItem(identity, body, options)
  return CODEX_JOURNAL_ADMITTED
}

export function appendCodexLifecycleTombstone(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity
): CodexJournalTranslationAdmission {
  if (sink.tryAppendTombstone) {
    return criticalAdmission(sink.tryAppendTombstone(identity, { lifecycle: true }))
  }
  sink.appendTombstone(identity, { lifecycle: true })
  return CODEX_JOURNAL_ADMITTED
}

export function appendCodexLifecycleTransition(
  sink: StructuredAgentSessionEventSink,
  identitySizeBound: AgentJournalItemIdentity,
  choice: CodexGoalRowChoice,
  attribution: AgentJournalRowAttribution
): CodexJournalTranslationAdmission {
  if (sink.tryAppendLifecycleTransition) {
    return criticalAdmission(
      sink.tryAppendLifecycleTransition(
        identitySizeBound,
        { kind: 'thread-goal', choice },
        attribution
      )
    )
  }
  const admission = appendCodexLifecycleItem(sink, identitySizeBound, choice.body, attribution)
  return admission.accepted ? publishCodexLifecycle(sink) : admission
}

export function publishCodexLifecycle(
  sink: StructuredAgentSessionEventSink
): CodexJournalTranslationAdmission {
  if (sink.tryPublish) {
    return criticalAdmission(sink.tryPublish({ lifecycle: true }))
  }
  sink.publish({ lifecycle: true })
  return CODEX_JOURNAL_ADMITTED
}

export function admitCodexLifecycleItems(
  sink: StructuredAgentSessionEventSink,
  settlementId: string,
  items: readonly Pick<CodexPendingJournalPrompt, 'identity' | 'body'>[],
  attribution: AgentJournalRowAttribution
): CodexJournalTranslationAdmission {
  if (items.length === 0) {
    return { accepted: false, reason: 'untranslated' }
  }
  if (sink.tryAppendLifecycleBatch) {
    const admission = criticalAdmission(
      sink.tryAppendLifecycleBatch(
        settlementId,
        items.map((item) => journalLifecycleItemMutation(attribution, item.identity, item.body)),
        { lifecycle: true }
      )
    )
    return admission.accepted ? publishCodexLifecycle(sink) : admission
  }
  for (const item of items) {
    const admission = appendCodexLifecycleItem(sink, item.identity, item.body, attribution)
    if (!admission.accepted) {
      return admission
    }
  }
  return publishCodexLifecycle(sink)
}

export function appendCodexTranslatedItem(
  sink: StructuredAgentSessionEventSink,
  event: CodexJournalItemNotification,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  attribution: AgentJournalRowAttribution & { observedAt?: number },
  turnId: string | null,
  item: CodexThreadItem,
  live?: { mcpApps?: CodexMcpAppCapture; attributionFor: CodexRowAttribution }
): CodexJournalTranslationAdmission {
  const { threadId, method, helperSnapshot, helperRevision } = event
  const attach = (mcpApp: AgentJournalMcpApp, retainedOutput?: JournalRetainedOutput) => {
    if (live && identity.provider === 'orca' && body.kind === 'tool-call') {
      return writeMcpAppRow(
        sink,
        identity,
        { ...body, mcpApp },
        typeof helperSnapshot === 'string'
          ? { turnScope: attribution.turnScope }
          : live.attributionFor(threadId, turnId),
        attribution.agentId ? 'codex-kept-tool' : 'literal-if-present',
        retainedOutput
      )
    }
  }
  if (method === 'item/completed' && body.kind === 'tool-call' && attribution.agentId) {
    body.codexHelperTurnId = turnId
    if (
      turnId &&
      helperSnapshot &&
      sink.tryReviseResolvedItemAndPublish &&
      ['commandExecution', 'mcpToolCall', 'dynamicToolCall'].includes(item.type)
    ) {
      if (
        helperSnapshot !== true &&
        item.type !== 'commandExecution' &&
        item.arguments === undefined
      ) {
        body.input = undefined
      }
      const bytes = estimateStructuredAgentSessionItemBytes(identity, body)
      const options = { ...attribution, lifecycle: true as const }
      const revise = sink.tryReviseResolvedItemAndPublish
      const withdraw = (app: AgentJournalMcpApp, extra: number) =>
        revise(bytes + extra + 32, { kind: 'missing-mcp-app', identity, app }, options)
      const apps = live?.mcpApps
      const onOutcome = apps?.afterSnapshot(threadId, turnId, item, bytes, attach, withdraw)
      const fillText = item.type === 'mcpToolCall' && !!body.output
      const request = {
        kind: 'codex-kept-tool' as const,
        identity,
        body,
        hasArguments: item.arguments !== undefined,
        guarded: helperSnapshot === true ? undefined : helperSnapshot,
        appData: !!onOutcome && hasAppData(item.result),
        capture: !!onOutcome && (appResourceUri(item) || true)
      }
      return revise(
        bytes + (fillText ? mcpAppReferenceBytes(body.mcpIdentity) : 4 * 1024),
        request,
        options,
        // Reserve retained text on demand. A worst-case reservation can reject the whole replay.
        (result) => {
          const held = result.retainedOutput
          if (held && result.kind === 'dropped' && !result.reason) {
            const retry = { ...request, retainedRevision: held.revision }
            if (revise(held.bytes, retry, options, onOutcome).accepted) {
              return
            }
          }
          onOutcome?.(result)
        }
      )
    }
  }
  if (typeof helperSnapshot === 'string') {
    return helperSnapshot === 'recover'
      ? writeKeptSnapshotItem(sink, identity, body, turnId, attribution, helperRevision)
      : { accepted: false, reason: 'untranslated' }
  }
  const admission = appendTranslatedItem(sink, method, identity, body, attribution)
  if (admission.accepted && identity.provider === 'orca') {
    void live?.mcpApps?.observe(threadId, turnId, item, attach, helperSnapshot)
  }
  return admission
}

/** A completed item settles its row's lifecycle; a running one appends and publishes. */
function appendTranslatedItem(
  sink: StructuredAgentSessionEventSink,
  method: string,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  attribution: AgentJournalRowAttribution & { observedAt?: number }
): CodexJournalTranslationAdmission {
  if (method === 'item/completed') {
    const admission = appendCodexLifecycleItem(sink, identity, body, attribution)
    return admission.accepted ? publishCodexLifecycle(sink) : admission
  }
  const options = requiresTerminalSettlement(body) ? { lifecycle: true } : {}
  const appendOptions = { ...options, ...attribution }
  const admission = sink.tryAppendItem
    ? sink.tryAppendItem(identity, body, appendOptions)
    : (sink.appendItem(identity, body, appendOptions), CODEX_JOURNAL_ADMITTED)
  if (!admission.accepted) {
    return admission
  }
  return sink.tryPublish
    ? sink.tryPublish(options)
    : (sink.publish(options), CODEX_JOURNAL_ADMITTED)
}
