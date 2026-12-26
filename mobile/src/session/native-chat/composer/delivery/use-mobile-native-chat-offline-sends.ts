import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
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
  queueMobileNativeChatOfflineSend,
  settleMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends,
  removeMobileNativeChatOfflineSends,
  resumeMobileNativeChatOfflineSends,
  returnMobileNativeChatOfflineSend,
  useMobileNativeChatOfflineSends,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import { useHomeChatCheck } from '../../home-chat-confirmation-store'
import { useMobileOfflineQueuedEdit } from './use-mobile-offline-queued-edit'

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

// Refused, so the composer keeps what was typed.
const refuseSend: Send = async () => false

export type MobileNativeChatOfflineQueue = {
  /** Its bot's current Home Chat may be another one: nothing sends or queues until the host says. */
  unconfirmed: boolean
  sends: readonly MobileNativeChatOfflineSend[]
  /** The chat can take a queued message now. */
  ready: boolean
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
  const { scope, sessionId = null, inputLockReason, send, readTargetSelection } = args
  const unconfirmed = useHomeChatCheck(sessionId) !== null
  const held = args.held || unconfirmed
  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  const offline = inputLockReason === 'disconnected'
  // Wait out the settle too, so a connection that blinks back doesn't send into a stale chat.
  const ready = inputLockReason === null && lockReason === null && !held
  const sends = useMobileNativeChatOfflineSends(scope)
  const { begin: edit, editor } = useMobileOfflineQueuedEdit(scope, sends)
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  }, [send])
  const [draining, setDraining] = useState(false)
  const drainingRef = useRef(false)

  const dispatch = useCallback(
    async (target: string, id: string, manual = false): Promise<boolean> => {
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
          queued,
          onHandBack: putBack
        })
      } finally {
        // A hand-back during the send (a lost command reply) already returned it paused; keep it.
        settleMobileNativeChatOfflineSend(destination.scope, queued.id, sent && !handedBack)
        drainingRef.current = false
        setDraining(false)
      }
      return sent
    },
    []
  )

  const head = sends[0]
  useEffect(() => {
    if (ready && scope && !draining && head && !head.paused && !head.sending && !head.editKey) {
      void dispatch(scope, head.id)
    }
  }, [dispatch, draining, head, ready, scope])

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
        ...(intent?.alternate ? { alternate: true } : {}),
        ...(intent?.goal ? { goal: true } : {}),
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
          text,
          readMobileNativeChatBoxQuestion(scope)
        )
      }
      // A queued message is a sent one to the user, so the terminal's History offers it too.
      recordTerminalInputHistory(text, 'chat')
      return true
    },
    [offline, readTargetSelection, scope, send]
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
      resumeMobileNativeChatOfflineSends(scope)
    }
    return true
  }, [scope])

  return {
    unconfirmed,
    sends,
    ready,
    lockReason,
    composerLock: {
      disabled: lockReason === 'waiting',
      offline: lockReason === 'disconnected'
    },
    composerHidden: inputLockReason === 'unreachable' || lockReason === 'unreachable',
    send: unconfirmed ? refuseSend : queueSend,
    sendNow,
    remove,
    resume,
    edit,
    editor
  }
}
