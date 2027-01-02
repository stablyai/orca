import { ChatMoveStepReply } from '#shared/rpc-contract/chat-move/chat-move-start'
import { CHAT_MOVE_COPY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  clearChatMoveRun,
  readChatMoveRun,
  runChatMove,
  subscribeChatMoveRuns,
  type ChatMoveRun
} from '@/runtime/native-chat/chat-move-runs'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { retainNativeChatHostOutage } from '@/runtime/native-chat/status/native-chat-host-outage-latch'
import { COMPUTER_FIELDS, environmentOfComputer } from '@/runtime/native-chat/status/moved-chats'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useRuntimeHostConfirmedConnected } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { useSessionFeed } from '../session/status/structured-agent-session-status-hooks'
import { NativeChatActionButton } from '../composer/controls/NativeChatActionButton'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { moveChatDraft } from '@/lib/agent-session/launch/structured-chat-moved-project'
import { nativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  checkChatDraftMoveSettled,
  isChatDraftMoveSettled
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { followMovedChat } from './follow-moved-chat'
import { chatMoveFailedWords } from './native-chat-move-words'
import { readComputerName } from '@/runtime/hosts/display/computer-name'

async function copyChat(target: RuntimeClientTarget, sessionId: string, targetSessionId: string) {
  const params = { action: 'copy', sessionId, targetSessionId }
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  const stream = await subscribeRuntimeRpc(target, 'chatMove.step', params, {
    onEvent: (frame) => (frame === 'checking' ? undefined : resolve(frame)),
    onClose: reject,
    onError: reject
  })
  const reply = ChatMoveStepReply.parse(await promise.finally(() => stream.unsubscribe()))
  return 'copyId' in reply ? reply.copyId : undefined
}

/** The chat stayed: why, with the same move to try again. A move another window runs says nothing. */
function failedMove(run: ChatMoveRun | undefined, agent: string, t: Translate) {
  if (run?.result?.state !== 'failed' || run.result.reason === 'busy') {
    return null
  }
  const { params, result } = run
  const { reason } = result
  const notice: NativeChatComposerNotice = {
    key: 'chat-move',
    kind: 'error',
    text: chatMoveFailedWords(reason, {
      agent,
      computer: params.targetLabel,
      server: params.from ? params.sourceLabel : params.targetLabel,
      t
    }),
    action: {
      label: t('components.native-chat.move.tryAgain', 'Try again'),
      // A warned command's turn has stopped, so this move passes; the host warns again of a new one.
      onClick: () => void runChatMove({ ...params, action: 'start' })
    },
    onDismiss: () => clearChatMoveRun(params.sessionId)
  }
  return { notices: [notice] }
}

const copyKeyOf = (target: RuntimeClientTarget, sessionId: string) =>
  `${executionHostIdForStructuredTarget(target)}:${sessionId}`
const openingCopies = new Set<string>()
const copyListeners = new Set<() => void>()
const notifyCopying = () => copyListeners.forEach((fn) => fn())
const subscribeCopying = (fn: () => void) => (
  copyListeners.add(fn),
  () => void copyListeners.delete(fn)
)
const onScreen = new Set<string>()

async function openCopy(target: RuntimeClientTarget, sessionId: string, targetSessionId: string) {
  const key = copyKeyOf(target, sessionId)
  if (openingCopies.has(key)) {
    return
  }
  openingCopies.add(key)
  notifyCopying()
  try {
    const id = await copyChat(target, sessionId, targetSessionId)
    // Someone who went on to another chat finds the copy in the list, and the draft still here.
    if (id && !onScreen.has(key)) {
      return
    }
    const opened = id && (await followMovedChat({ sessionId }, id, target)) === 'opened'
    if (!opened && (!id || onScreen.has(key))) {
      showChatOpenUnavailable()
    }
  } catch {
    showChatOpenUnavailable()
  } finally {
    openingCopies.delete(key)
    notifyCopying()
  }
}

/** The computer a chat went to, as this one knows it now, and whether it answers. */
function useOtherComputer(installationId: string | undefined) {
  const environmentId = useAppStoreFieldsWhen(
    installationId !== undefined,
    COMPUTER_FIELDS,
    (state) => installationId && environmentOfComputer(state, installationId),
    undefined
  )
  const pairedAs = useAppStoreFieldsWhen(
    Boolean(environmentId),
    EXECUTION_HOST_LABEL_FIELDS,
    (state) =>
      environmentId &&
      selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId)),
    undefined
  )
  const connected = useRuntimeHostConfirmedConnected(environmentId || null)
  const there = useMemo(
    (): RuntimeClientTarget =>
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
    [environmentId]
  )
  // Said only once a lost connection lasts, as in any chat on that computer.
  const outage = useNativeChatHostOutage(there)
  useEffect(
    () => (environmentId ? retainNativeChatHostOutage(environmentId) : undefined),
    [environmentId]
  )
  const reachable = environmentId === '' || connected
  return { environmentId, pairedAs, there, outage, reachable }
}

/** Leads on to the chat as soon as it can be opened, and keeps why it couldn't. */
function useFollowing(
  { sessionId, tabId }: { sessionId: string; tabId: string },
  goesOnAs: string | undefined,
  target: RuntimeClientTarget,
  copying: boolean
) {
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<'deleted' | 'failed'>()
  // What was found stays said while the copy is made.
  const next = failure || !copying ? goesOnAs : undefined
  useEffect(() => {
    if (!next) {
      return
    }
    let current = true
    void followMovedChat({ sessionId, tabId }, next, target)
      .catch(() => 'failed' as const)
      .then((result) => current && setFailure(result === 'opened' ? undefined : result))
    return () => {
      current = false
      setFailure(undefined)
    }
  }, [attempt, next, sessionId, tabId, target])
  return { failure, followAgain: () => setAttempt((count) => count + 1) }
}

type Action = NativeChatComposerNotice['action']

function say(text: string, action?: Action, unsure = false) {
  const kind = unsure ? ({ kind: 'host', tone: 'muted' } as const) : ({ kind: 'move' } as const)
  return { sendBlockedReason: text, notices: [{ key: 'chat-move', text, action, ...kind }] }
}

function sayMoved(
  t: Translate,
  name: { computer?: string },
  place: 'unpaired' | 'deleted' | 'failed' | undefined,
  { copy, retry, connect }: Record<'copy' | 'retry' | 'connect', Action>
) {
  if (place === 'unpaired') {
    const text = t(
      'components.native-chat.move.unpaired',
      'This chat is on {{computer}}, which is no longer paired.',
      name
    )
    return say(text, copy)
  }
  if (place === 'deleted') {
    return say(
      t('components.native-chat.move.deleted', 'This chat was deleted on {{computer}}.', name),
      copy
    )
  }
  return say(
    t('components.native-chat.move.continuesOn', 'Continues on {{computer}}', name),
    place === 'failed' ? retry : connect
  )
}

/** Where its host says a chat went or came from. */
export function useNativeChatMoveNote(sessionId: string, target: RuntimeClientTarget) {
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const read = () => {
    const note = feed.getNamingSnapshot().get(sessionId)
    return note?.movedTo || note?.movedFrom || note?.moveState ? note : undefined
  }
  return useSyncExternalStore(subscribe, read, read)
}

/** What was last asked of the chat's move; an answer goes once it is no longer needed. */
function useReadRun(
  sessionId: string,
  state: 'locked' | 'moved' | undefined,
  shown: boolean
): ChatMoveRun | undefined {
  const subscribe = useCallback(
    (listener: () => void) => subscribeChatMoveRuns(listener, sessionId),
    [sessionId]
  )
  const run = useSyncExternalStore(subscribe, () => readChatMoveRun(sessionId))
  // Opening it again asks again.
  useEffect(() => (shown ? clearChatMoveRun(sessionId) : undefined), [sessionId, shown])
  const over = run?.result?.state === 'moved' || run?.result?.state === 'released'
  // Until the chat's own state says so too, the answer keeps it from being asked again.
  useEffect(() => {
    if (over && state !== 'locked') {
      clearChatMoveRun(sessionId)
    }
  }, [over, sessionId, state])
  return run
}

/** For a chat that went to another computer: takes the person there, or says why it can't. The chat
 *  that arrived takes over the unsent draft whenever it is shown, however it was opened. */
export function useNativeChatMovedPlace(
  {
    sessionId,
    tabId,
    target,
    isVisible,
    agentLabel
  }: Omit<NativeChatStructuredViewProps, 'mode'> & { agentLabel: string },
  worktreeId: string | null,
  note: ReturnType<typeof useNativeChatMoveNote>
): {
  notices: NativeChatComposerNotice[]
  /** Absent while the chat is still this one's: after a failed move it goes on as before. */
  sendBlockedReason?: string
} | null {
  const t = useTranslate()
  const { movedTo, movedFrom, moveState } = note ?? {}
  useEffect(() => {
    if (!isVisible || !movedFrom || !worktreeId) {
      return
    }
    const from = structuredAgentSessionDraftScopeKey(movedFrom)
    const to = structuredAgentSessionDraftScopeKey(sessionId)
    if (isChatDraftMoveSettled(from, to)) {
      return
    }
    const executionHostId = executionHostIdForStructuredTarget(target)
    let current = true
    void nativeChatComposerDraftsLoaded().then(async (loaded) => {
      if (current && loaded && !(await checkChatDraftMoveSettled(from, to)) && current) {
        void moveChatDraft({ sessionId, worktreeId, executionHostId }, movedFrom)
      }
    })
    return () => {
      current = false
    }
  }, [isVisible, movedFrom, sessionId, target, worktreeId])
  const { environmentId, pairedAs, there, outage, reachable } = useOtherComputer(
    movedTo?.installationId
  )
  const copyKey = copyKeyOf(target, sessionId)
  const copying = useSyncExternalStore(
    subscribeCopying,
    () => openingCopies.has(copyKey),
    () => openingCopies.has(copyKey)
  )
  const remoteCopySupported =
    useStructuredAgentSessionHostCapabilityState(
      movedTo && target.kind === 'environment' ? target : null,
      CHAT_MOVE_COPY_RUNTIME_CAPABILITY,
      true
    ) === 'supported'
  const canCopy = target.kind === 'local' || remoteCopySupported
  useEffect(() => {
    if (isVisible) {
      onScreen.add(copyKey)
    }
    return () => void onScreen.delete(copyKey)
  }, [copyKey, isVisible])

  const ask = useCallback(
    async (action: 'resolve' | 'retry' | 'keep') => {
      if (movedTo) {
        await runChatMove({
          action,
          sessionId,
          from: target.kind === 'environment' ? target.environmentId : null,
          to: environmentId || null,
          sourceLabel: await readComputerName(target),
          targetLabel: movedTo.label
        })
      }
    },
    [environmentId, movedTo, sessionId, target]
  )

  const state = movedTo?.state
  const shown = isVisible && state !== undefined
  const run = useReadRun(sessionId, state, shown)
  const waitsForBot = state === 'locked' && movedTo?.withBot === true
  useEffect(() => {
    if (!copying && shown && state === 'locked' && !waitsForBot && !run && reachable) {
      void ask('resolve')
    }
  }, [ask, copying, reachable, run, shown, state, waitsForBot])

  const goesOnAs = state === 'moved' && shown && reachable ? movedTo?.sessionId : undefined
  const { failure, followAgain } = useFollowing({ sessionId, tabId }, goesOnAs, there, copying)

  const asking = run && !run.result ? run.params.action : undefined
  const moving = asking === 'start' || asking === 'retry'
  if (!movedTo && !moving) {
    if (!moveState) {
      return failedMove(run, agentLabel, t)
    }
    const elsewhere = {
      computer: t('components.native-chat.typedBy.anotherComputer', 'another computer')
    }
    return say(
      moveState === 'moved'
        ? t('components.native-chat.move.continuesOn', 'Continues on {{computer}}', elsewhere)
        : t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', elsewhere)
    )
  }
  const name = { computer: pairedAs || movedTo?.label || run?.params.targetLabel }
  if (waitsForBot) {
    return say(t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', name))
  }
  const again = (onClick: () => void) => ({
    label: t('components.native-chat.move.tryAgain', 'Try again'),
    onClick
  })
  const copyAction =
    canCopy || copying
      ? {
          label: t('components.native-chat.move.continueInCopy', 'Continue in a copy'),
          disabled: copying || Boolean(asking),
          wraps: true,
          onClick: () => movedTo && void openCopy(target, sessionId, movedTo.sessionId)
        }
      : undefined
  if (state === 'moved') {
    const copyButton = copyAction && <NativeChatActionButton {...copyAction} />
    const connect = {
      label: t('components.native-chat.move.connect', 'Connect'),
      disabled: copying,
      onClick: () => void connectRuntimeHostAndReloadProjects(environmentId || ''),
      status: copyButton
    }
    const retry = { ...again(followAgain), disabled: copying, status: copyButton }
    const place = environmentId === null ? 'unpaired' : failure
    const line = sayMoved(t, name, place, { copy: copyAction, retry, connect })
    return place || outage || copying ? line : { ...line, notices: [] }
  }
  const keeping = asking === 'keep'
  if (keeping || run?.result?.reason === 'absent') {
    const keep = (
      <NativeChatActionButton
        label={t('components.native-chat.move.keepHere', 'Keep it here')}
        disabled={keeping}
        onClick={() => void ask('keep')}
      />
    )
    return say(
      t('components.native-chat.move.notThere', 'The chat isn’t on {{computer}}.', name),
      { ...again(() => void ask('retry')), disabled: keeping, status: keep },
      true
    )
  }
  const unsure = run?.result?.state === 'locked' || run?.result?.state === 'failed'
  if (!moving && (copying || environmentId == null || outage || unsure)) {
    return say(
      t(
        'components.native-chat.move.cannotReach',
        'Can’t reach {{computer}}. The chat may already be there.',
        name
      ),
      {
        ...again(() => void ask('resolve')),
        disabled: copying,
        status: state === 'locked' && copyAction && <NativeChatActionButton {...copyAction} />
      },
      true
    )
  }
  return say(t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', name))
}
