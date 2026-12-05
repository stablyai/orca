import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { shallow } from 'zustand/shallow'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { structuredChatShownName } from '@/runtime/native-chat/naming/structured-chat-shown-name'
import {
  getStructuredAgentSessionStatusFeed,
  structuredAgentSessionStatusFeedKey
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getReachableRuntimeSessionMirrorTargets } from '@/runtime/web-session-tabs-sync/subscriptions/runtime-session-mirror-targets'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  isNativeChatQuestionRetired,
  type NativeChatQuestionRef
} from './native-chat-question-queue'

type QuestionHost = {
  target: RuntimeClientTarget
  pairingRevision: number | null
  label: string | null
}

export type NativeChatQuestionCandidate = NativeChatQuestionRef &
  QuestionHost & {
    workspaceId: string
    agent: AgentSessionStatusSummary['agent']
    sessionName: string | null
  }

const EMPTY_QUESTIONS: readonly NativeChatQuestionCandidate[] = []

function questionRefs(summary: AgentSessionStatusSummary | undefined) {
  return Array.isArray(summary?.pendingBlockingQuestions)
    ? summary.pendingBlockingQuestions
    : undefined
}

export function isLiveNativeChatQuestion(candidate: NativeChatQuestionCandidate): boolean {
  const { target, pairingRevision, sessionId, epoch, itemId, revision } = candidate
  if (
    target.kind === 'environment' &&
    getRuntimeEnvironmentRevision(target.environmentId) !== pairingRevision
  ) {
    return false
  }
  const feed = getStructuredAgentSessionStatusFeed(target)
  const summary = feed.getSnapshot().get(sessionId)
  return (
    feed.getSessionObservation(sessionId) === 'live' &&
    summary?.blockingQuestionEpoch === epoch &&
    questionRefs(summary)?.some((ref) => ref?.itemId === itemId && ref.revision === revision) ===
      true
  )
}

type QuestionHostFeed = {
  host: QuestionHost
  feed: ReturnType<typeof getStructuredAgentSessionStatusFeed>
  sessions: Map<string, NativeChatQuestionCandidate[]>
  // Why: a release drops questions without retiring them; the later authoritative empty must still notify.
  awaitingRetirement: Set<string>
  stop: () => void
}

function questionCandidateStore() {
  const feeds = new Map<string, QuestionHostFeed>()
  const listeners = new Set<() => void>()
  let snapshot = EMPTY_QUESTIONS
  // Why: a dropped session can retire a dismissal or hold even when the visible list stays equal.
  let sessionDropped = false

  const publish = (): void => {
    const next = [...feeds.values()].flatMap(({ feed, sessions }) =>
      [...sessions].flatMap(([sessionId, questions]) =>
        feed.getSessionObservation(sessionId) === 'live' ? questions : []
      )
    )
    // Why: status events repeat unchanged questions; a new snapshot would re-render the popup host.
    if (
      !sessionDropped &&
      next.length === snapshot.length &&
      next.every((question, i) => shallow(question, snapshot[i]))
    ) {
      return
    }
    sessionDropped = false
    snapshot = next
    listeners.forEach((listener) => listener())
  }

  const refresh = (
    hostKey: string,
    { host, feed, sessions, awaitingRetirement }: QuestionHostFeed,
    touched: ReadonlySet<string> | null
  ): boolean => {
    let changed = false
    const summaries = feed.getSnapshot()
    const sessionIds =
      touched ?? new Set([...sessions.keys(), ...awaitingRetirement, ...summaries.keys()])
    for (const sessionId of sessionIds) {
      const summary = summaries.get(sessionId)
      const refs = questionRefs(summary)
      if (!summary || !refs?.length) {
        const retired =
          !summary || (refs !== undefined && feed.getSessionObservation(sessionId) === 'live')
        const dropped = sessions.delete(sessionId)
        if (retired ? awaitingRetirement.delete(sessionId) || dropped : dropped) {
          sessionDropped = changed = true
        }
        if (dropped && !retired) {
          awaitingRetirement.add(sessionId)
        }
        continue
      }
      awaitingRetirement.delete(sessionId)
      const next = refs.flatMap((ref): NativeChatQuestionCandidate[] =>
        ref &&
        typeof ref.itemId === 'string' &&
        Number.isSafeInteger(ref.revision) &&
        Number.isFinite(ref.observedAt)
          ? [
              {
                ...host,
                hostKey,
                sessionId,
                workspaceId: summary.workspaceId,
                agent: summary.agent,
                sessionName: structuredChatShownName(feed, sessionId),
                epoch: summary.blockingQuestionEpoch,
                itemId: ref.itemId,
                revision: ref.revision,
                observedAt: ref.observedAt
              }
            ]
          : []
      )
      sessions.set(sessionId, next)
      changed = true
    }
    return changed
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setHosts: (hosts: readonly QuestionHost[]): void => {
      let changed = false
      const nextKeys = new Set<string>()
      for (const host of hosts) {
        const hostKey = structuredAgentSessionStatusFeedKey(host.target)
        nextKeys.add(hostKey)
        const previous = feeds.get(hostKey)
        if (previous) {
          if (
            previous.host.pairingRevision !== host.pairingRevision ||
            previous.host.label !== host.label
          ) {
            previous.host = { ...host, target: previous.host.target }
            changed = refresh(hostKey, previous, null) || changed
          }
          continue
        }
        const feed = getStructuredAgentSessionStatusFeed(host.target)
        const release = feed.activate()
        const owned: QuestionHostFeed = {
          host,
          feed,
          sessions: new Map(),
          awaitingRetirement: new Set(),
          stop: () => {}
        }
        const unsubscribe = feed.subscribe((touched) => {
          if (refresh(hostKey, owned, touched)) {
            publish()
          }
        })
        owned.stop = () => {
          unsubscribe()
          release()
        }
        feeds.set(hostKey, owned)
        refresh(hostKey, owned, null)
        changed = true
      }
      for (const [hostKey, owned] of feeds) {
        if (!nextKeys.has(hostKey)) {
          feeds.delete(hostKey)
          owned.stop()
          changed = true
        }
      }
      if (changed) {
        publish()
      }
    },
    isRetired: (question: NativeChatQuestionRef): boolean => {
      const feed = feeds.get(question.hostKey)?.feed
      return feed
        ? isNativeChatQuestionRetired(
            question,
            feed.getSnapshot().get(question.sessionId),
            feed.getSessionObservation(question.sessionId)
          )
        : false
    }
  }
}

function selectHostInputs(state: AppState, statuses: RuntimeStatuses) {
  return {
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeStatusByEnvironmentId: statuses
  }
}

export function useNativeChatQuestionCandidates() {
  const sharedHosts = useSharedBotHosts()
  const inputs = useAppStoreWithHostStatuses(selectHostInputs, shallow)
  const nextHosts = useMemo(() => {
    const sharedNames = new Map(sharedHosts.map((host) => [host.environmentId, host.ownerName]))
    const pairedNames = new Map(inputs.runtimeEnvironments.map((host) => [host.id, host.name]))
    const targets = getReachableRuntimeSessionMirrorTargets({
      ...inputs,
      sharedHostEnvironmentIds: new Set(sharedNames.keys()),
      additionalEnvironmentIds: [...pairedNames.keys(), ...sharedNames.keys()]
    })
    const hosts: QuestionHost[] = isPairedWebClientWindow()
      ? []
      : [{ target: { kind: 'local' }, label: null, pairingRevision: null }]
    for (const { environmentId, pairingRevision } of targets) {
      hosts.push({
        target: { kind: 'environment', environmentId },
        pairingRevision,
        label: pairedNames.get(environmentId) ?? sharedNames.get(environmentId) ?? null
      })
    }
    return hosts
  }, [inputs, sharedHosts])
  const [store] = useState(() => questionCandidateStore())
  useEffect(() => () => store.setHosts([]), [store])
  useEffect(() => store.setHosts(nextHosts), [store, nextHosts])
  const candidates = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { candidates, isRetired: store.isRetired }
}
