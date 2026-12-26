import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { readMobileNativeChatInFlightSend } from './mobile-native-chat-in-flight-sends'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { useSettledMobileNativeChatInputLock } from '../field/use-mobile-native-chat-input-lease'
import { readMobileNativeChatBoxQuestion } from '../drafts/mobile-native-chat-draft-table'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatPickedSkills,
  readMobileNativeChatSkillOrigin,
  readMobileNativeChatDraftEditGeneration,
  clearMobileNativeChatDraftForSend
} from '../drafts/mobile-native-chat-draft-store'
import { recordTerminalInputHistory } from '../../../../terminal/history/terminal-input-history'
import {
  beginMobileNativeChatOfflineSend,
  canBeginMobileNativeChatOfflineSend,
  queueMobileNativeChatOfflineSend,
  settleMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends,
  removeMobileNativeChatOfflineSends,
  resumeMobileNativeChatOfflineSends,
  returnMobileNativeChatOfflineSend,
  useMobileNativeChatOfflineSends,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import { useMobileOfflineQueuedEdit } from './use-mobile-offline-queued-edit'

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

export type MobileNativeChatOfflineQueue = {
  sends: readonly MobileNativeChatOfflineSend[]
  /** The chat can take a queued message now. */
  ready: boolean
  sessionId?: string | null
  /** The lock the composer shows, settled so a blink doesn't flash it. */
  lockReason: MobileNativeChatInputLockReason | null
  /** The composer's lock: a chat waiting on its terminal takes no input; an offline one queues. */
  composerLock: { disabled: boolean; offline: boolean }
  /** No composer at all: nothing typed now could reach the chat or wait for it. */
  composerHidden: boolean
  /** The composer's Send: queues while offline or behind earlier queued messages, else sends. */
  send: Send
  sendNow: (id: string) => Promise<boolean>
  remove: (ids: string[]) => Promise<boolean>
  resume: () => Promise<boolean>
  edit: ReturnType<typeof useMobileOfflineQueuedEdit>['begin']
  editor: ReturnType<typeof useMobileOfflineQueuedEdit>['editor']
}

/** Sends typed while the desktop is out wait here, in order, and go once the chat can send again. */
export function useMobileNativeChatOfflineQueue(args: {
  scope: string | null
  sessionId?: string | null
  /** The input lock as the chat reports it; the queue settles it for the composer too. */
  inputLockReason: MobileNativeChatInputLockReason | null
  /** Not yet: a structured chat hasn't loaded its session (no fence to send with), or a terminal agent waits on a prompt, shown or folded away, that queued text would answer. */
  held: boolean
  send: Send
  /** Snapshots the active staged target when queueing a message while offline. */
  readTargetSelection?: () => StructuredAgentSessionTargetSelection | undefined
}): MobileNativeChatOfflineQueue {
  const { scope, sessionId, inputLockReason, held, send, readTargetSelection } = args
  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  const offline = inputLockReason === 'disconnected'
  // Wait out the settle too, so a connection that blinks back doesn't send into a stale chat.
  const ready = inputLockReason === null && lockReason === null && !held
  const sends = useMobileNativeChatOfflineSends(scope)
  const { begin: editQueued, editor } = useMobileOfflineQueuedEdit(scope, sends)
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  }, [send])
  const [draining, setDraining] = useState(false)
  const drainingRef = useRef(false)

  const dispatch = useCallback(
    async (target: string, id: string, manual = false): Promise<boolean> => {
      const candidate = readMobileNativeChatOfflineSends(target).find((send) => send.id === id)
      if (!candidate || (candidate.sessionId && candidate.sessionId !== sessionId)) {
        return false
      }
      const queued = beginMobileNativeChatOfflineSend(target, id, manual)
      if (!queued) {
        return false
      }
      drainingRef.current = true
      setDraining(true)
      // A tab closed meanwhile took its queue with it; a late answer must not bring one back. A reopened one moved it.
      const destination = mobileNativeChatDraftDestination(target)
      let handedBack = false
      const putBack = () => {
        handedBack = true
        if (destination.active) {
          returnMobileNativeChatOfflineSend(destination.scope, queued)
        }
      }
      let sent = false
      try {
        sent = await sendRef.current(queued.text, {
          ...(queued.alternate ? { alternate: true } : {}),
          ...(queued.goal ? { goal: true } : {}),
          ...(queued.targetSelection ? { targetSelection: queued.targetSelection } : {}),
          ...(queued.replySourceMessageId
            ? { replySourceMessageId: queued.replySourceMessageId }
            : {}),
          queued,
          onHandBack: putBack
        })
      } finally {
        // A hand-back during the send (a lost command reply) already returned it paused; keep it.
        // A hand-back during the send (a lost command reply) already returned it paused; keep it.
        if (!queued.sessionId || !readMobileNativeChatInFlightSend(queued.id)) {
          settleMobileNativeChatOfflineSend(destination.scope, queued.id, sent && !handedBack)
        }
        drainingRef.current = false
        setDraining(false)
      }
      return sent
    },
    [sessionId]
  )

  const head = sends.find((send) => !send.sessionId || send.sessionId === sessionId)
  const readyHead =
    head &&
    !head.paused &&
    !head.sending &&
    !head.editKey &&
    canBeginMobileNativeChatOfflineSend(sends, head)
      ? head
      : undefined
  useEffect(() => {
    if (ready && scope && !draining && readyHead) {
      void dispatch(scope, readyHead.id)
    }
  }, [dispatch, draining, readyHead, ready, scope])

  const queueSend = useCallback<Send>(
    async (text, intent) => {
      // Behind anything already queued, paused or not, so messages reach the agent in the order sent.
      const waiting = readMobileNativeChatOfflineSends(scope).length > 0
      if (!scope || !(offline || waiting || drainingRef.current)) {
        const accepted = await send(text, intent)
        if (accepted) {
          recordTerminalInputHistory(text, 'chat')
        }
        return accepted
      }
      // A send that carries its own inputs leaves the composer alone; else the composer's chips go with it.
      const own = intent?.queued
      const replySessionId =
        own?.sessionId ?? (intent?.originalReplyDraft !== undefined ? sessionId : null)
      const draftInputs = own ? undefined : readMobileNativeChatDraftInputs(scope)
      const { images, files } = own ?? draftInputs!
      const draftTarget = draftInputs?.targetSelection
      const targetSelection = own
        ? own.targetSelection
        : (intent?.targetSelection ??
          readTargetSelection?.() ??
          (draftTarget && {
            agent: draftTarget.agent,
            ...(draftTarget.options && { options: draftTarget.options }),
            ...(draftTarget.permissionMode && { permissionMode: draftTarget.permissionMode })
          }))
      queueMobileNativeChatOfflineSend(scope, {
        text,
        ...(replySessionId ? { sessionId: replySessionId } : {}),
        ...(intent?.alternate ? { alternate: true } : {}),
        ...(intent?.goal ? { goal: true } : {}),
        ...((own?.replySourceMessageId ?? intent?.replySourceMessageId)
          ? { replySourceMessageId: own?.replySourceMessageId ?? intent?.replySourceMessageId }
          : {}),
        images: [...images],
        files: [...files],
        skills: own ? [...own.skills] : readMobileNativeChatPickedSkills(scope),
        skillOrigin: own ? own.skillOrigin : readMobileNativeChatSkillOrigin(scope),
        ...(targetSelection ? { targetSelection } : {})
      })
      if (!own) {
        updateMobileNativeChatDraftInputs(scope, (current) => ({
          ...current,
          images: [],
          files: []
        }))
        clearMobileNativeChatDraftForSend(
          scope,
          readMobileNativeChatDraftEditGeneration(scope),
          intent?.originalReplyDraft ?? text,
          readMobileNativeChatBoxQuestion(scope)
        )
      }
      // A queued message is a sent one to the user, so the terminal's History offers it too.
      recordTerminalInputHistory(text, 'chat')
      return true
    },
    [offline, readTargetSelection, scope, send, sessionId]
  )

  const sendNow = useCallback(
    async (id: string) => {
      if (!scope || !ready || drainingRef.current) {
        return false
      }
      return dispatch(scope, id, true)
    },
    [dispatch, ready, scope]
  )

  const remove = useCallback(
    async (ids: string[]) => {
      if (scope) {
        removeMobileNativeChatOfflineSends(scope, ids)
      }
      return true
    },
    [scope]
  )

  const resume = useCallback(async () => {
    if (scope) {
      resumeMobileNativeChatOfflineSends(scope, sessionId)
    }
    return true
  }, [scope, sessionId])

  const edit = useCallback(
    async (id: string) => {
      const queued = readMobileNativeChatOfflineSends(scope).find((entry) => entry.id === id)
      if (!scope || !queued || queued.sessionId) {
        return false
      }
      return editQueued(id)
    },
    [editQueued, scope]
  )
  return {
    sends,
    ready,
    sessionId,
    lockReason,
    composerLock: {
      disabled: lockReason === 'waiting',
      offline: lockReason === 'disconnected'
    },
    composerHidden: inputLockReason === 'unreachable' || lockReason === 'unreachable',
    send: queueSend,
    sendNow,
    remove,
    resume,
    edit,
    editor
  }
}
