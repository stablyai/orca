import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { AppState } from '@/store/types'
import { useTranslate } from '@/i18n/use-translate'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { structuredAgentSessionStatusFeedKey } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { tuiAgentDisplayName } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  pendingStructuredSessionPrompts,
  type StructuredPromptItem
} from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  agentSessionPromptQuestions,
  type AgentSessionPromptResponse
} from '../../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { collectTabGroupLayoutGroupIds } from '../../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { getEffectiveLayoutForWorktree } from '@/components/terminal/workspace-mounting/split-group-mount'
import { createNativeChatSurfaceEntriesSelector } from '../../pane/routing/NativeChatSurfaceHost'
import type { StructuredAgentSessionReadSnapshot } from '../../session/structured/read/structured-agent-session-read-owner-contract'
import { getStructuredAgentSessionReadOwner } from '../../session/structured/read/structured-agent-session-read-owner'
import {
  useStructuredAgentSessionMutate,
  type StructuredAgentSessionMutate
} from '../../session/structured/writes/use-structured-agent-session-mutate'
import { respondToStructuredAgentSessionPrompt } from '../structured-agent-session-prompt-response'
import { useStructuredPromptResponseHold } from '../use-structured-prompt-response-hold'
import {
  dismissNativeChatQuestions,
  EMPTY_NATIVE_CHAT_QUESTION_QUEUE,
  nativeChatQuestionKey,
  nativeChatQuestionSessionKey,
  reconcileNativeChatQuestionQueue
} from './native-chat-question-queue'
import {
  isLiveNativeChatQuestion,
  useNativeChatQuestionCandidates,
  type NativeChatQuestionCandidate
} from './use-native-chat-question-candidates'
import { NativeChatQuestionPopup } from './NativeChatQuestionPopup'

const OVERLAY_ATTRIBUTES = ['data-modal-overlay-open', 'data-onboarding-overlay-open']

function subscribeOverlayOpen(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.body, { attributes: true, attributeFilter: OVERLAY_ATTRIBUTES })
  return () => observer.disconnect()
}

function bodyOverlayOpen(): boolean {
  return OVERLAY_ATTRIBUTES.some((attribute) => document.body.hasAttribute(attribute))
}

function createVisibleSessionsSelector() {
  const selectEntries = createNativeChatSurfaceEntriesSelector()
  return (state: AppState): Set<string> => {
    const { activeWorktreeId, activeView } = state
    if (
      !activeWorktreeId ||
      activeView !== 'terminal' ||
      selectWorktreeCreationSurfaceShown(state)
    ) {
      return new Set()
    }
    const layout = getEffectiveLayoutForWorktree(
      activeWorktreeId,
      state.layoutByWorktree,
      state.groupsByWorktree,
      state.activeGroupIdByWorktree
    )
    const groupIds = collectTabGroupLayoutGroupIds(layout)
    const webHostId = getPairedWebClientEnvironmentId(state)
    const visible = new Set<string>()
    for (const { isActive, groupId, owner, tab } of selectEntries(state, activeWorktreeId, true)) {
      const target = structuredAgentSessionTargetForHost(owner)
      if (isActive && groupIds.has(groupId) && target) {
        const hostKey = structuredAgentSessionStatusFeedKey(
          target.kind === 'local' && webHostId
            ? { kind: 'environment', environmentId: webHostId }
            : target
        )
        visible.add(nativeChatQuestionSessionKey({ hostKey, sessionId: tab.entityId }))
      }
    }
    return visible
  }
}

type ResponseHold = { question: NativeChatQuestionCandidate; key: string }

export function NativeChatQuestionPopupHost(): React.JSX.Element | null {
  const { candidates, isRetired } = useNativeChatQuestionCandidates()
  const selectVisibleSessions = useMemo(() => createVisibleSessionsSelector(), [])
  const visibleSessions = useAppStore(useShallow(selectVisibleSessions))
  const settingsOpen = useAppStore((state) => state.activeView === 'settings')
  const overlayOpen = useSyncExternalStore(subscribeOverlayOpen, bodyOverlayOpen)
  const [queueState, setQueueState] = useState(EMPTY_NATIVE_CHAT_QUESTION_QUEUE)
  const [holds, setHolds] = useState<ReadonlyMap<string, ResponseHold>>(new Map())
  const { state, queue } = reconcileNativeChatQuestionQueue(queueState, candidates, {
    visibleSessions,
    overlayOpen: overlayOpen || settingsOpen,
    isRetired
  })
  if (state !== queueState) {
    setQueueState(state)
  }
  const retiredHolds = [...holds].filter(
    ([, { question }]) =>
      isRetired(question) ||
      candidates.some(
        (candidate) =>
          nativeChatQuestionKey(candidate) === nativeChatQuestionKey(question) &&
          candidate.revision > question.revision
      )
  )
  if (retiredHolds.length > 0) {
    const next = new Map(holds)
    retiredHolds.forEach(([key]) => next.delete(key))
    setHolds(next)
  }
  const head = queue[0]
  if (!head) {
    return null
  }
  const key = nativeChatQuestionKey(head)
  return (
    <ConnectedQuestionPopup
      key={key}
      candidate={head}
      total={queue.length}
      heldKey={holds.get(key)?.key ?? null}
      setHeldKey={(update) => {
        setHolds((current) => {
          const previous = current.get(key)?.key ?? null
          const value = typeof update === 'function' ? update(previous) : update
          if (previous === value) {
            return current
          }
          const next = new Map(current)
          if (value === null) {
            next.delete(key)
          } else {
            next.set(key, { question: head, key: value })
          }
          return next
        })
      }}
      onLater={() => setQueueState((current) => dismissNativeChatQuestions(current, [head]))}
      onClose={() => setQueueState((current) => dismissNativeChatQuestions(current, queue))}
    />
  )
}

function matchingQuestion(
  snapshot: StructuredAgentSessionReadSnapshot,
  candidate: NativeChatQuestionCandidate
) {
  const { current, state } = snapshot
  if (
    !current ||
    state.fence === null ||
    (candidate.epoch !== undefined && state.epoch !== candidate.epoch)
  ) {
    return undefined
  }
  const { requestMarker, requestAuthority } = state
  if (
    requestMarker &&
    (requestMarker.version !== requestAuthority?.version ||
      requestMarker.sessionId !== candidate.sessionId ||
      requestMarker.epoch !== state.epoch)
  ) {
    return undefined
  }
  return pendingStructuredSessionPrompts({
    journalItems: state.items,
    currentRequests: state.currentRequests,
    actionablePromptIds: state.actionablePromptIds
  }).find(
    (item) =>
      item.body.kind === 'question' &&
      item.itemId === candidate.itemId &&
      item.revision === candidate.revision
  )
}

function ConnectedQuestionPopup({
  candidate,
  total,
  heldKey,
  setHeldKey,
  onLater,
  onClose
}: {
  candidate: NativeChatQuestionCandidate
  total: number
  heldKey: string | null
  setHeldKey: Dispatch<SetStateAction<string | null>>
  onLater: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { sessionId, target, workspaceId, agent } = candidate
  const hostId = getRuntimeTargetHostId(target)
  const owner = useMemo(
    () => getStructuredAgentSessionReadOwner(sessionId, target),
    [sessionId, target]
  )
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot)
  useEffect(
    () =>
      owner.activate({
        getState: useAppStore.getState,
        showsReplyText: false,
        subscribeRetryNow: (retry) =>
          target.kind === 'environment'
            ? subscribeRuntimeHostContactRegained(target.environmentId, retry)
            : () => {}
      }),
    [owner, target]
  )

  const stateRef = useRef(snapshot.state)
  const { admit } = useStructuredAgentSessionMutate({ sessionId, target, stateRef })
  const respond = (item: StructuredPromptItem, response: AgentSessionPromptResponse) => {
    const current = owner.getSnapshot()
    const canRespond = () =>
      useAppStore.getState().activeView !== 'settings' &&
      !bodyOverlayOpen() &&
      isLiveNativeChatQuestion(candidate) &&
      matchingQuestion(owner.getSnapshot(), candidate) !== undefined &&
      owner.getSnapshot().state.fence === current.state.fence
    stateRef.current = current.state
    const action = canRespond() ? admit() : null
    if (!action) {
      return Promise.resolve(null)
    }
    // The answer-capability probe can outlive the prompt or the pairing used for this press.
    const mutate: StructuredAgentSessionMutate = (...args) =>
      canRespond() ? action.mutate(...args) : Promise.resolve(null)
    return respondToStructuredAgentSessionPrompt({ item, response, action: { ...action, mutate } })
  }
  const hold = useStructuredPromptResponseHold(respond, { heldKey, setHeldKey })
  const prompt = isLiveNativeChatQuestion(candidate)
    ? matchingQuestion(snapshot, candidate)
    : undefined

  const workspaceName = useAppStore((state) => {
    const scope = parseWorkspaceKey(workspaceId)
    return scope?.type === 'folder'
      ? selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, hostId)?.name
      : findWorktreeById(state, workspaceId, hostId)?.displayName
  })
  const sessionName =
    candidate.sessionName ??
    tuiAgentDisplayName(agent) ??
    t('components.native-chat.questionPopup.untitledChat', 'Agent chat')
  return (
    <NativeChatQuestionPopup
      workspaceName={
        workspaceName ?? t('components.native-chat.questionPopup.workspace', 'Workspace')
      }
      sessionName={sessionName}
      hostName={
        target.kind === 'environment'
          ? (candidate.label ?? t('components.native-chat.questionPopup.remoteHost', 'Remote host'))
          : null
      }
      total={total}
      question={
        prompt?.body.kind === 'question'
          ? {
              key: `${prompt.itemId}:${prompt.revision}`,
              questions: agentSessionPromptQuestions(prompt.body),
              submitting: hold.holds(prompt),
              onAnswer: (response) => {
                void hold.respond(prompt, response)
              }
            }
          : null
      }
      onGoToChat={() => {
        if (isLiveNativeChatQuestion(candidate)) {
          void openDesktopStructuredSession(
            { kind: 'notification', sessionId, worktreeId: workspaceId, agent },
            { target, retry: 'open' }
          )
        }
      }}
      onLater={onLater}
      onClose={onClose}
    />
  )
}
