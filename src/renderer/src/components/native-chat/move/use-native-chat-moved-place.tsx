import { ChatMoveStepReply } from '#shared/rpc-contract/chat-move/chat-move-start'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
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
      onClick: () =>
        void runChatMove({
          ...params,
          action: 'start',
          // Seen once, going on is the person's own decision.
          ...(reason === 'commands' ? { confirmCommands: true } : {})
        })
    },
    onDismiss: () => clearChatMoveRun(params.sessionId)
  }
  return { notices: [notice] }
}

const openingCopies = new Set<string>()
const onScreen = new Set<string>()

async function openCopy(
  target: RuntimeClientTarget,
  sessionId: string,
  targetSessionId: string,
  setCopying: (active: boolean) => void
) {
  if (openingCopies.has(sessionId)) {
    return
  }
  openingCopies.add(sessionId)
  setCopying(true)
  try {
    const id = await copyChat(target, sessionId, targetSessionId)
    // Someone who went on to another chat finds the copy in the list, and the draft still here.
    if (id && !onScreen.has(sessionId)) {
      return
    }
    const opened = id && (await followMovedChat({ sessionId }, id, target)) === 'opened'
    if (!opened && (!id || onScreen.has(sessionId))) {
      showChatOpenUnavailable()
    }
  } catch {
    showChatOpenUnavailable()
  } finally {
    openingCopies.delete(sessionId)
    setCopying(false)
  }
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
  worktreeId: string | null
): {
  notices: NativeChatComposerNotice[]
  /** Absent while the chat is still this one's: after a failed move it goes on as before. */
  sendBlockedReason?: string
} | null {
  const t = useTranslate()
  const { feed, subscribe } = useSessionFeed(sessionId, target)
  const read = () => {
    const note = feed.getNamingSnapshot().get(sessionId)
    return note?.movedTo || note?.movedFrom ? note : undefined
  }
  const { movedTo, movedFrom } = useSyncExternalStore(subscribe, read, read) ?? {}
  useEffect(() => {
    if (isVisible && movedFrom && worktreeId) {
      const executionHostId = executionHostIdForStructuredTarget(target)
      void moveChatDraft({ sessionId, worktreeId, executionHostId }, movedFrom)
    }
  }, [isVisible, movedFrom, sessionId, target, worktreeId])
  const environmentId = useAppStoreFieldsWhen(
    movedTo !== undefined,
    COMPUTER_FIELDS,
    (state) => movedTo && environmentOfComputer(state, movedTo.installationId),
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
  const run = useSyncExternalStore(subscribeChatMoveRuns, () => readChatMoveRun(sessionId))
  const [copying, setCopying] = useState(false)
  useEffect(() => {
    if (isVisible) {
      onScreen.add(sessionId)
    }
    return () => void onScreen.delete(sessionId)
  }, [isVisible, sessionId])
  const reachable = environmentId === '' || connected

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
  // Opening it again asks again.
  useEffect(() => (shown ? clearChatMoveRun(sessionId) : undefined), [sessionId, shown])
  useEffect(() => {
    if (!copying && shown && state === 'locked' && !run && reachable) {
      void ask('resolve')
    }
  }, [ask, copying, reachable, run, shown, state])

  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<'deleted' | 'failed'>()
  // What was found stays said while the copy is made.
  const continuesAs =
    (failure || !copying) && state === 'moved' && shown && reachable
      ? movedTo?.sessionId
      : undefined
  useEffect(() => {
    if (!continuesAs) {
      return
    }
    let current = true
    void followMovedChat({ sessionId, tabId }, continuesAs, there)
      .catch(() => 'failed' as const)
      .then((result) => current && setFailure(result === 'opened' ? undefined : result))
    return () => {
      current = false
      setFailure(undefined)
    }
  }, [attempt, continuesAs, sessionId, tabId, there])

  const asking = run && !run.result ? run.params.action : undefined
  const moving = asking === 'start' || asking === 'retry'
  if (!movedTo && !moving) {
    return failedMove(run, agentLabel, t)
  }
  const name = { computer: pairedAs || movedTo?.label || run?.params.targetLabel }
  const say = (text: string, action?: NativeChatComposerNotice['action'], unsure = false) => {
    const kind = unsure ? ({ kind: 'host', tone: 'muted' } as const) : ({ kind: 'move' } as const)
    return { sendBlockedReason: text, notices: [{ key: 'chat-move', text, action, ...kind }] }
  }
  const again = (onClick: () => void) => ({
    label: t('components.native-chat.move.tryAgain', 'Try again'),
    onClick
  })
  const copyAction = {
    label: t('components.native-chat.move.continueInCopy', 'Continue in a copy'),
    disabled: copying || Boolean(asking),
    onClick: () => movedTo && void openCopy(target, sessionId, movedTo.sessionId, setCopying)
  }
  if (state === 'moved') {
    const ended = environmentId === null || failure === 'deleted'
    const text =
      environmentId === null
        ? t(
            'components.native-chat.move.unpaired',
            'This chat is on {{computer}}, which is no longer paired.',
            name
          )
        : ended
          ? t('components.native-chat.move.deleted', 'This chat was deleted on {{computer}}.', name)
          : t('components.native-chat.move.continuesOn', 'Continues on {{computer}}', name)
    const connect = {
      label: t('components.native-chat.move.connect', 'Connect'),
      onClick: () => void connectRuntimeHostAndReloadProjects(environmentId || '')
    }
    const retry = again(() => setAttempt((count) => count + 1))
    const line = say(text, ended ? copyAction : failure ? retry : connect)
    return ended || outage || failure ? line : { ...line, notices: [] }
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
  if (!moving && (environmentId == null || outage || unsure)) {
    return say(
      t(
        'components.native-chat.move.cannotReach',
        'Can’t reach {{computer}}. The chat may already be there.',
        name
      ),
      {
        ...again(() => void ask('resolve')),
        disabled: copying,
        status: state === 'locked' && <NativeChatActionButton {...copyAction} />
      },
      true
    )
  }
  return say(t('components.native-chat.move.movingTo', 'Moving to {{computer}}…', name))
}
