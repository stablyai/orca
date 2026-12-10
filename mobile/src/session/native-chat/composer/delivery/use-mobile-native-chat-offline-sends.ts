import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { readMobileNativeChatInFlightSend } from './mobile-native-chat-in-flight-sends'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { useSettledMobileNativeChatInputLock } from '../field/use-mobile-native-chat-input-lease'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  returnMobileNativeChatDraftAttachments,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatPickedSkills,
  readMobileNativeChatSkillOrigin,
  recordMobileNativeChatSkillPick,
  restoreMobileNativeChatPickedSkills,
  setMobileNativeChatDraftText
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
  /** Takes a queued message back into the composer. */
  edit: (id: string) => Promise<boolean>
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
}): MobileNativeChatOfflineQueue {
  const { scope, sessionId, inputLockReason, held, send } = args
  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  const offline = inputLockReason === 'disconnected'
  // Wait out the settle too, so a connection that blinks back doesn't send into a stale chat.
  const ready = inputLockReason === null && lockReason === null && !held
  const sends = useMobileNativeChatOfflineSends(scope)
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  }, [send])
  const [draining, setDraining] = useState(false)
  const drainingRef = useRef(false)

  const dispatch = useCallback(
    async (target: string, queued: MobileNativeChatOfflineSend): Promise<boolean> => {
      if (
        (queued.sessionId && queued.sessionId !== sessionId) ||
        !beginMobileNativeChatOfflineSend(target, queued.id)
      ) {
        return false
      }
      drainingRef.current = true
      setDraining(true)
      // A tab closed meanwhile took its queue with it; a late answer must not bring one back.
      const destination = mobileNativeChatDraftDestination(target)
      let handedBack = false
      const putBack = () => {
        handedBack = true
        if (destination.active) {
          returnMobileNativeChatOfflineSend(target, queued)
        }
      }
      let sent = false
      try {
        sent = await sendRef.current(queued.text, {
          ...(queued.alternate ? { alternate: true } : {}),
          ...(queued.goal ? { goal: true } : {}),
          queued,
          onHandBack: putBack
        })
      } finally {
        // A hand-back during the send (a lost command reply) already returned it paused; keep it.
        if (!queued.sessionId || !readMobileNativeChatInFlightSend(queued.id)) {
          settleMobileNativeChatOfflineSend(target, queued.id, sent && !handedBack)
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
    head && !head.paused && canBeginMobileNativeChatOfflineSend(sends, head) ? head : undefined
  useEffect(() => {
    if (ready && scope && !draining && readyHead) {
      void dispatch(scope, readyHead)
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
      const { images, files } = own ?? readMobileNativeChatDraftInputs(scope)
      queueMobileNativeChatOfflineSend(scope, {
        text,
        ...(replySessionId ? { sessionId: replySessionId } : {}),
        ...(intent?.alternate ? { alternate: true } : {}),
        ...(intent?.goal ? { goal: true } : {}),
        images: [...images],
        files: [...files],
        skills: own ? [...own.skills] : readMobileNativeChatPickedSkills(scope),
        skillOrigin: own ? own.skillOrigin : readMobileNativeChatSkillOrigin(scope)
      })
      if (!own) {
        updateMobileNativeChatDraftInputs(scope, (current) => ({
          ...current,
          images: [],
          files: []
        }))
        const draft = intent?.originalReplyDraft ?? text
        setMobileNativeChatDraftText(scope, (current) => (current === draft ? '' : current))
      }
      // A queued message is a sent one to the user, so the terminal's History offers it too.
      recordTerminalInputHistory(text, 'chat')
      return true
    },
    [offline, scope, send, sessionId]
  )

  const sendNow = useCallback(
    async (id: string) => {
      const queued = readMobileNativeChatOfflineSends(scope).find((entry) => entry.id === id)
      if (!scope || !queued || !ready || drainingRef.current) {
        return false
      }
      return dispatch(scope, queued)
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
      removeMobileNativeChatOfflineSends(scope, [id])
      let restored = ''
      setMobileNativeChatDraftText(scope, (current) => {
        restored = appendReturnedDraftText(current, queued.text)
        return restored
      })
      returnMobileNativeChatDraftAttachments(
        mobileNativeChatDraftDestination(scope),
        queued.images,
        queued.files
      )
      restoreMobileNativeChatPickedSkills(scope, queued.skills)
      // A picked skill leading the text still reads as chat, as it did when queued.
      const origin = queued.skillOrigin
      if (origin && restored.split(/\s/, 1)[0] === origin) {
        const path = queued.skills.find((skill) => skill.name === origin.slice(1))?.path
        recordMobileNativeChatSkillPick(scope, { token: origin, ...(path ? { path } : {}) })
      }
      return true
    },
    [scope]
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
    edit
  }
}
