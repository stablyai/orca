import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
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
  queueMobileNativeChatOfflineSend,
  settleMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends,
  removeMobileNativeChatOfflineSends,
  resumeMobileNativeChatOfflineSends,
  returnMobileNativeChatOfflineSend,
  stripMissingMobileNativeChatOfflineSendImages,
  useMobileNativeChatOfflineSends,
  type MobileNativeChatOfflineSend,
  type MobileNativeChatOfflineSendOutcome
} from './mobile-native-chat-offline-sends'

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

export type PrepareOfflineQueuedImages = (
  scope: string,
  queued: MobileNativeChatOfflineSend
) => Promise<'ready' | 'failed' | 'missing-image'>

export type MobileNativeChatOfflineQueue = {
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
  /** "Send without it": drops the images that never reached the host and sends the rest. */
  sendWithoutMissingImages: (id: string) => Promise<boolean>
  remove: (ids: string[]) => Promise<boolean>
  resume: () => Promise<boolean>
  /** Takes a queued message back into the composer. */
  edit: (id: string) => Promise<boolean>
}

/** Sends typed while the desktop is out wait here, in order, and go once the chat can send again. */
export function useMobileNativeChatOfflineQueue(args: {
  scope: string | null
  /** The input lock as the chat reports it; the queue settles it for the composer too. */
  inputLockReason: MobileNativeChatInputLockReason | null
  /** Not yet: a structured chat hasn't loaded its session (no fence to send with), or a terminal agent waits on a prompt, shown or folded away, that queued text would answer. */
  held: boolean
  send: Send
  /** Uploads a queued message's phone-only images before its send opens a budget or a terminal lock. */
  prepareQueuedImages?: PrepareOfflineQueuedImages
}): MobileNativeChatOfflineQueue {
  const { scope, inputLockReason, held, send, prepareQueuedImages } = args
  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  const offline = inputLockReason === 'disconnected'
  // Wait out the settle too, so a connection that blinks back doesn't send into a stale chat.
  const ready = inputLockReason === null && lockReason === null && !held
  const sends = useMobileNativeChatOfflineSends(scope)
  const sendRef = useRef(send)
  const prepareRef = useRef(prepareQueuedImages)
  // What the chat shows now, read again once a queued message's images are up.
  const shownRef = useRef({ scope, ready })
  useLayoutEffect(() => {
    sendRef.current = send
    prepareRef.current = prepareQueuedImages
    shownRef.current = { scope, ready }
  }, [prepareQueuedImages, ready, scope, send])
  const [draining, setDraining] = useState(false)
  const drainingRef = useRef(false)

  const dispatch = useCallback(
    async (target: string, queued: MobileNativeChatOfflineSend): Promise<boolean> => {
      if (!beginMobileNativeChatOfflineSend(target, queued.id)) {
        return false
      }
      drainingRef.current = true
      setDraining(true)
      // A tab closed meanwhile took its queue with it; a late answer must not bring one back.
      const destination = mobileNativeChatDraftDestination(target)
      const live = () => readMobileNativeChatOfflineSends(target).find((e) => e.id === queued.id)
      let handedBack = false
      let outcome: MobileNativeChatOfflineSendOutcome | 'kept' = 'failed'
      try {
        // Phone-only images go up first, inside the send's own lock so nothing else drains it.
        if (queued.images.some((image) => !image.path) && prepareRef.current) {
          const prepared = await prepareRef.current(target, queued)
          if (prepared !== 'ready') {
            outcome = prepared
            return false
          }
          // The uploads took a while: another tab may show now, or a prompt opened that the text
          // would answer. It stays queued, with its paths, and goes when its chat is ready again.
          if (shownRef.current.scope !== target || !shownRef.current.ready) {
            outcome = 'kept'
            return false
          }
        }
        // Read back: the uploads saved their paths, and a delete meanwhile sends nothing.
        const current = live()
        if (!current || !destination.active) {
          return false
        }
        const putBack = () => {
          handedBack = true
          if (destination.active) {
            returnMobileNativeChatOfflineSend(target, live() ?? current)
          }
        }
        const sent = await sendRef.current(current.text, {
          ...(current.alternate ? { alternate: true } : {}),
          ...(current.goal ? { goal: true } : {}),
          queued: current,
          onHandBack: putBack
        })
        if (sent && !handedBack) {
          outcome = 'sent'
        }
        return sent
      } finally {
        // A hand-back during the send (a lost command reply) already returned it paused; keep it.
        settleMobileNativeChatOfflineSend(target, queued.id, outcome)
        drainingRef.current = false
        setDraining(false)
      }
    },
    []
  )

  const head = sends[0]
  useEffect(() => {
    if (ready && scope && !draining && head && !head.paused && !head.sending) {
      void dispatch(scope, head)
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
      const { images, files } = own ?? readMobileNativeChatDraftInputs(scope)
      queueMobileNativeChatOfflineSend(scope, {
        text,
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
        setMobileNativeChatDraftText(scope, (current) => (current === text ? '' : current))
      }
      // A queued message is a sent one to the user, so the terminal's History offers it too.
      recordTerminalInputHistory(text, 'chat')
      return true
    },
    [offline, scope, send]
  )

  const sendNow = useCallback(
    async (id: string) => {
      const queued = readMobileNativeChatOfflineSends(scope).find((entry) => entry.id === id)
      if (!scope || !queued || queued.paused === 'missing-image' || !ready || drainingRef.current) {
        return false
      }
      return dispatch(scope, queued)
    },
    [dispatch, ready, scope]
  )

  const sendWithoutMissingImages = useCallback(
    async (id: string) => {
      if (!scope) {
        return false
      }
      const cleaned = stripMissingMobileNativeChatOfflineSendImages(scope, id)
      if (!cleaned) {
        return false
      }
      if (!ready || drainingRef.current) {
        return true
      }
      return dispatch(scope, cleaned)
    },
    [dispatch, ready, scope]
  )

  const remove = useCallback(
    async (ids: string[]) => {
      if (scope) {
        removeMobileNativeChatOfflineSends(scope, ids, { discardCache: true })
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

  const edit = useCallback(
    async (id: string) => {
      const queued = readMobileNativeChatOfflineSends(scope).find((entry) => entry.id === id)
      if (!scope || !queued) {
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
    lockReason,
    composerLock: {
      disabled: lockReason === 'waiting',
      offline: lockReason === 'disconnected'
    },
    composerHidden: inputLockReason === 'unreachable' || lockReason === 'unreachable',
    send: queueSend,
    sendNow,
    sendWithoutMissingImages,
    remove,
    resume,
    edit
  }
}
