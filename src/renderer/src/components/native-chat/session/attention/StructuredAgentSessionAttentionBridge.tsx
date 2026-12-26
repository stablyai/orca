import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import {
  registerAgentSubjectReadCapture,
  subscribeAgentSubjectReads,
  sameStructuredReadTarget,
  type StructuredSubjectRead
} from '@/attention/agent-subject-read-actions'
import { findStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import { structuredAttentionReadObservation } from './structured-attention-read-observation'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { alertsOnViewedPrompts } from '../../../../../../shared/notifications/notification-source-gate'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionTurnCompletionFeed } from '@/runtime/native-chat/status/structured-agent-session-turn-completion-feed'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { acknowledgeStructuredAgentSessionAttention } from '@/runtime/native-chat/attention/structured-agent-session-attention-acknowledgment'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  dispatchStructuredPromptAttention,
  dispatchStructuredTurnCompletionAttention
} from './structured-attention-dispatch'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { createAttentionTabsSelector } from './structured-attention-tabs'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  readBotBackgroundSessionTabs,
  subscribeBotBackgroundSessionTabs
} from '../../../bots/chats/bot-background-sessions'
import { useSharedBotTablessAttention } from './shared-bot-tabless-attention'

/** Subscribe per open tab: attention needs that tab’s surface/liveness, and reading it retires its host-pushed phone alerts. */
const StructuredAgentSessionAttention = memo(function StructuredAgentSessionAttention({
  tab,
  owner
}: {
  tab: StructuredTab
  owner: ExecutionHostId | null
}): React.JSX.Element | null {
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  return target ? <StructuredAgentSessionOwnedAttention tab={tab} target={target} /> : null
})

function StructuredAgentSessionOwnedAttention({
  tab,
  target
}: {
  tab: StructuredTab
  target: RuntimeClientTarget
}): null {
  const feed = useMemo(() => getStructuredAgentSessionTurnCompletionFeed(target), [target])
  useEffect(() => feed.activate(), [feed])
  const paneKey = chatPaneKey(tab.entityId)
  const readFrontier = useRef<StructuredSubjectRead | undefined>(undefined)
  // Only a mark-read silences a prompt the user is viewing when focus suppression is off.
  const explicitFrontier = useRef<StructuredSubjectRead | undefined>(undefined)
  // Whether a prompt was handed over while focus suppression was off, so main may keep its banner.
  const mayKeepPromptBanner = useRef(false)
  // Where the newest edge this tab was handed sits in the journal: what lit its row.
  const surfaced = useRef<AgentJournalCursor | undefined>(undefined)
  // A remote prompt this desktop relayed to its phones, until the host says none is pending.
  const relayedPrompt = useRef<
    | { scope: AgentSessionExecutionLocation; raisedAt: number; journalCursor?: AgentJournalCursor }
    | undefined
  >(undefined)
  const settleRelayedPrompt = useRef<() => void>(() => {})
  useEffect(() => {
    let lastAttempt: { observationKey: string; explicit: boolean } | undefined
    const stopCapture = registerAgentSubjectReadCapture(paneKey, (intent) => {
      const state = findStructuredAgentSessionReadOwner(tab.entityId, target)?.getSnapshot().state
      const viewed = state?.cursor
        ? { cursor: state.cursor, observationKey: structuredAttentionReadObservation(state) }
        : undefined
      // Marking the row read covers what lit it, even unmounted or hidden; never a later edge.
      const edge = intent === 'explicit' ? surfaced.current : undefined
      const boundary =
        edge && (!viewed || isLaterCursor(edge, viewed.cursor))
          ? {
              cursor: edge,
              observationKey: `${viewed?.observationKey ?? ''}|edge:${edge.epoch}:${edge.sequence}`
            }
          : viewed
      if (!boundary) {
        return null
      }
      return {
        target,
        sessionId: tab.entityId,
        observedCursor: { ...boundary.cursor },
        observationKey: boundary.observationKey,
        ...(intent === 'explicit' ? { intent } : {})
      }
    })
    const executionHost =
      target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : undefined
    const stopRead = subscribeAgentSubjectReads((_reads, readsBySubjectKey) => {
      const read = readsBySubjectKey.get(paneKey)?.structured
      if (
        !read ||
        read.sessionId !== tab.entityId ||
        !sameStructuredReadTarget(read.target, target)
      ) {
        return
      }
      advanceReadFrontier(readFrontier, read)
      if (read.intent === 'explicit') {
        advanceReadFrontier(explicitFrontier, read)
      }
      // A mark-read after a view of the same state still has a kept prompt banner to retire.
      if (
        read.observationKey === lastAttempt?.observationKey &&
        (lastAttempt.explicit || read.intent !== 'explicit' || !mayKeepPromptBanner.current)
      ) {
        return
      }
      const attempt = { observationKey: read.observationKey, explicit: read.intent === 'explicit' }
      lastAttempt = attempt
      const localRetirement = (async (): Promise<boolean> => {
        try {
          await window.api?.notifications?.dismiss?.(
            [],
            [paneKey],
            [
              {
                paneKey,
                sessionId: read.sessionId,
                observedCursor: read.observedCursor,
                ...(read.intent ? { intent: read.intent } : {}),
                ...(executionHost ? { executionHost } : {})
              }
            ]
          )
          return true
        } catch (error) {
          console.warn('[structured-session-attention] local retirement failed', error)
          return false
        }
      })()
      void Promise.all([
        localRetirement,
        acknowledgeStructuredAgentSessionAttention(target, read.sessionId, read.observedCursor)
      ]).then((results) => {
        // An older result cannot release a newer read when the prompt set repeats.
        if (lastAttempt === attempt && results.some((succeeded) => !succeeded)) {
          lastAttempt = undefined
        }
      })
    })
    return () => {
      stopRead()
      stopCapture()
      // A closed chat keeps no prompt banner its viewer held: no settle reaches it after unmount.
      if (mayKeepPromptBanner.current) {
        void window.api?.notifications?.structuredChatClosed?.(paneKey)?.catch((error: unknown) => {
          console.warn('[structured-session-attention] closed chat retirement failed', error)
        })
      }
      readFrontier.current = undefined
      explicitFrontier.current = undefined
      mayKeepPromptBanner.current = false
      surfaced.current = undefined
    }
  }, [paneKey, tab.entityId, target])
  useEffect(
    () =>
      feed.subscribe((edge) => {
        const payload = edge.type === 'prompt' ? edge.prompt : edge.completion
        const cursor = payload.sessionId === tab.entityId ? payload.journalCursor : undefined
        if (cursor && (!surfaced.current || isLaterCursor(cursor, surfaced.current))) {
          surfaced.current = { ...cursor }
        }
        if (edge.type === 'prompt') {
          if (edge.prompt.sessionId === tab.entityId) {
            if (target.kind === 'environment') {
              const owedCursor = relayedPrompt.current?.journalCursor
              const journalCursor =
                cursor && (!owedCursor || isLaterCursor(cursor, owedCursor)) ? cursor : owedCursor
              relayedPrompt.current = {
                scope: edge.prompt.scope,
                raisedAt: Math.max(edge.prompt.raisedAt, relayedPrompt.current?.raisedAt ?? 0),
                // Bounds the settle to prompts this tab knew of, so a later one keeps its banner.
                ...(journalCursor ? { journalCursor: { ...journalCursor } } : {})
              }
            }
            const owed = relayedPrompt.current
            const status =
              target.kind === 'environment'
                ? getStructuredAgentSessionStatusFeed(target)
                : undefined
            const alreadyResolved =
              status !== undefined &&
              owed !== undefined &&
              promptStatusResolved(
                status,
                tab.entityId,
                status.getSnapshot().get(tab.entityId),
                owed.raisedAt
              )
            if (
              !alreadyResolved &&
              alertsOnViewedPrompts(useAppStore.getState().settings?.notifications)
            ) {
              mayKeepPromptBanner.current = true
            }
            const ownRead = (read: StructuredSubjectRead | undefined) =>
              read?.sessionId === tab.entityId && sameStructuredReadTarget(read.target, target)
                ? read
                : undefined
            dispatchStructuredPromptAttention(tab, edge.prompt, target, () => ({
              latest: ownRead(readFrontier.current),
              explicit: ownRead(explicitFrontier.current),
              suppressDelivery: alreadyResolved
            }))
            // Settle after any dispatch so main can reconcile the relay it just recorded.
            settleRelayedPrompt.current()
          }
        } else if (edge.completion.sessionId === tab.entityId) {
          dispatchStructuredTurnCompletionAttention(tab, edge.completion, target)
        }
      }),
    [feed, tab, target]
  )
  useEffect(() => {
    if (target.kind !== 'environment') {
      return undefined
    }
    // Separate sockets: settle on a live row dated after the prompt; updatedAt only rises per epoch.
    const status = getStructuredAgentSessionStatusFeed(target)
    let settling = false
    // A rejected settle is retried only once the mirror holds a different row.
    let rejectedRow: AgentSessionStatusSummary | undefined
    const settle = (): void => {
      const owed = relayedPrompt.current
      const summary = status.getSnapshot().get(tab.entityId)
      if (
        settling ||
        !owed ||
        summary === rejectedRow ||
        !promptStatusResolved(status, tab.entityId, summary, owed.raisedAt)
      ) {
        return
      }
      settling = true
      void Promise.resolve(
        window.api?.notifications?.settleStructuredPrompts?.(
          owed.scope,
          tab.entityId,
          toRuntimeExecutionHostId(target.environmentId),
          owed.journalCursor
        )
      )
        .then(
          () => {
            // A prompt relayed meanwhile keeps its own claim.
            if (relayedPrompt.current === owed) {
              relayedPrompt.current = undefined
            }
          },
          (error: unknown) => {
            rejectedRow = summary
            console.warn('[structured-session-attention] relayed prompt settlement failed', error)
          }
        )
        .finally(() => {
          settling = false
          // Rows that landed during the call were skipped; judge the mirror as it is now.
          settle()
        })
    }
    settleRelayedPrompt.current = settle
    const stopListening = status.subscribeSession(tab.entityId, settle)
    const release = status.activate()
    return () => {
      stopListening()
      release()
      settleRelayedPrompt.current = () => {}
      relayedPrompt.current = undefined
    }
  }, [tab.entityId, target])
  return null
}

function advanceReadFrontier(
  frontier: { current: StructuredSubjectRead | undefined },
  read: StructuredSubjectRead
): void {
  const previous = frontier.current?.observedCursor
  if (!previous || isLaterCursor(read.observedCursor, previous)) {
    frontier.current = { ...read, observedCursor: { ...read.observedCursor } }
  }
}

function promptStatusResolved(
  status: StructuredAgentSessionStatusFeedOwner,
  sessionId: string,
  summary: AgentSessionStatusSummary | undefined,
  raisedAt: number
): boolean {
  return (
    summary !== undefined &&
    summary.status !== 'attention' &&
    summary.updatedAt > raisedAt &&
    status.getSessionObservation(sessionId) === 'live'
  )
}

/** Another epoch counts as later: rewinds re-mint the journal, and only edges are live news. */
function isLaterCursor(candidate: AgentJournalCursor, current: AgentJournalCursor): boolean {
  return candidate.epoch !== current.epoch || candidate.sequence > current.sequence
}

export function StructuredAgentSessionAttentionBridge(): React.JSX.Element | null {
  const [selectTabs] = useState(createAttentionTabsSelector)
  const tabs = useAppStoreKey('unifiedTabsByWorktree', selectTabs)
  const background = useSyncExternalStore(
    subscribeBotBackgroundSessionTabs,
    readBotBackgroundSessionTabs,
    readBotBackgroundSessionTabs
  )
  const sessions = useMemo(() => {
    // A tab and a bot's background session can share one read capture.
    const seen = new Set<string>()
    return [...tabs, ...background].filter((tab) => {
      if (seen.has(tab.entityId)) {
        return false
      }
      seen.add(tab.entityId)
      return true
    })
  }, [tabs, background])
  useSharedBotTablessAttention()
  return sessions.length ? <SessionAttentionTargets sessions={sessions} /> : null
}

function SessionAttentionTargets({
  sessions
}: {
  sessions: readonly StructuredTab[]
}): React.JSX.Element {
  const unstamped = useMemo(
    () => [
      ...new Set(sessions.filter((tab) => tab.executionHostId == null).map((tab) => tab.worktreeId))
    ],
    [sessions]
  )
  const owners = useLegacyOwners(unstamped)
  return (
    <>
      {sessions.map((tab) => (
        <StructuredAgentSessionAttention
          key={`${tab.id}:${tab.entityId}`}
          tab={tab}
          owner={tab.executionHostId ?? owners?.get(tab.worktreeId) ?? null}
        />
      ))}
    </>
  )
}

// Pass only IDs. The store's subscription can outlive the tabs it first resolved.
function useLegacyOwners(
  ids: readonly string[]
): ReadonlyMap<string, ExecutionHostId | null> | null {
  return useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((state) =>
      ids.length === 0
        ? null
        : new Map(ids.map((id) => [id, resolveStructuredAgentSessionOwner(state, id)] as const))
    )
  )
}
