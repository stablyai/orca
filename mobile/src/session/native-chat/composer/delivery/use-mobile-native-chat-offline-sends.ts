import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { useSettledMobileNativeChatInputLock } from '../field/use-mobile-native-chat-input-lease'
import { readMobileNativeChatBoxQuestion } from '../drafts/mobile-native-chat-draft-table'
import {
  mobileNativeChatDraftDestination,
  type MobileNativeChatDraftDestination,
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
  pauseMobileNativeChatOfflineSendsForGoneAgent,
  readMobileNativeChatOfflineSends,
  removeMobileNativeChatOfflineSends,
  resumeMobileNativeChatOfflineSends,
  returnMobileNativeChatOfflineSend,
  useMobileNativeChatOfflineSends,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import { catchUpSharedDraftRow } from '../../../../drafts/durable-draft-rows'
import { mobileNativeChatDraftRowKey } from '../drafts/mobile-native-chat-draft-port'
import { useMobileOfflineQueuedEdit } from './use-mobile-offline-queued-edit'
import { readMobileNativeChatInFlightSend } from './mobile-native-chat-in-flight-sends'

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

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
  remove: (ids: string[]) => Promise<boolean>
  resume: () => Promise<boolean>
  edit: ReturnType<typeof useMobileOfflineQueuedEdit>['begin']
  editor: ReturnType<typeof useMobileOfflineQueuedEdit>['editor']
}

/** Sends typed while the desktop is out, or the chat's agent is gone, wait here in order and go once the chat can
 *  send again. */
export function useMobileNativeChatOfflineQueue(args: {
  scope: string | null
  /** The input lock as the chat reports it; the queue settles it for the composer too. */
  inputLockReason: MobileNativeChatInputLockReason | null
  /** The chat's agent has exited, even while a disconnect is the lock reason shown. */
  agentExited?: boolean
  /** Not yet: a structured chat hasn't loaded its session (no fence to send with), or a terminal agent waits on a prompt, shown or folded away, that queued text would answer. */
  held: boolean
  send: Send
  /** Snapshots the active staged target when queueing a message while offline. */
  readTargetSelection?: () => StructuredAgentSessionTargetSelection | undefined
}): MobileNativeChatOfflineQueue {
  const { scope, inputLockReason, held, send, readTargetSelection } = args
  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  // A gone agent holds sends as a dropped connection does: queued here, sent once it is back.
  // Settling counts too: a chat that is just back takes a send as the drain does, not into a stale chat.
  const holding =
    inputLockReason === 'disconnected' ||
    lockReason === 'disconnected' ||
    inputLockReason === 'agent-exited'
  // Wait out the settle too, so a connection that blinks back doesn't send into a stale chat.
  const ready = inputLockReason === null && lockReason === null && !held
  const sends = useMobileNativeChatOfflineSends(scope)
  const { begin: edit, editor } = useMobileOfflineQueuedEdit(scope, sends)
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  }, [send])

  // A journal echo can remove the sending row before its request returns.
  const draining = useRef<MobileNativeChatDraftDestination[]>([])
  const [drained, finishDrain] = useReducer((count: number) => count + 1, 0)
  const isDraining = useCallback(
    (target: string) => draining.current.some((entry) => entry.active && entry.scope === target),
    []
  )

  const dispatch = useCallback(
    async (target: string, id: string, manual = false): Promise<boolean> => {
      if (isDraining(target)) {
        return false
      }
      const queued = beginMobileNativeChatOfflineSend(target, id, manual)
      if (!queued) {
        return false
      }
      // A tab closed meanwhile took its queue with it; a late answer must not bring one back. A reopened one moved it.
      const destination = mobileNativeChatDraftDestination(target)
      draining.current.push(destination)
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
          fromOfflineQueue: true,
          onHandBack: putBack
        })
      } finally {
        // An unresolved structured send still owns its queue position until the journal or hand-back settles it.
        const inFlight = readMobileNativeChatInFlightSend(queued.id)
        if (!sent || handedBack || inFlight?.send.kind !== 'structured') {
          settleMobileNativeChatOfflineSend(destination.scope, queued.id, sent && !handedBack)
        }
        draining.current = draining.current.filter((entry) => entry !== destination)
        finishDrain()
      }
      return sent
    },
    [isDraining]
  )

  const agentGone = inputLockReason === 'agent-exited' || args.agentExited === true
  // What this exit already paused once: a Resume or Send the person chose since stands.
  const pausedForExit = useRef<{ scope: string; ids: Set<string> } | null>(null)
  useEffect(() => {
    if (!agentGone || !scope) {
      pausedForExit.current = null
      return
    }
    // Queued before the exit was known, or restored from saved drafts after it: held as one queued after it is.
    const seen =
      pausedForExit.current?.scope === scope ? pausedForExit.current.ids : new Set<string>()
    const fresh = new Set(sends.filter((send) => !seen.has(send.id)).map((send) => send.id))
    pausedForExit.current = { scope, ids: new Set([...seen, ...fresh]) }
    if (fresh.size > 0) {
      pauseMobileNativeChatOfflineSendsForGoneAgent(scope, fresh)
    }
  }, [agentGone, scope, sends])

  useEffect(() => {
    const head = sends[0]
    if (!ready || !scope || !head || head.paused || head.sending || head.editKey) {
      return
    }
    // Another page can hold the same queue; one covering this one may be sending it.
    let current = true
    const caughtUp = catchUpSharedDraftRow(mobileNativeChatDraftRowKey(scope), () => current)
    if (!caughtUp) {
      void dispatch(scope, head.id)
      return
    }
    void caughtUp.then(() => (current ? dispatch(scope, head.id) : undefined))
    return () => {
      current = false
    }
  }, [dispatch, drained, ready, scope, sends])

  const queueSend = useCallback<Send>(
    async (text, intent) => {
      // Behind anything already queued, paused or not, so messages reach the agent in the order sent.
      const waiting = readMobileNativeChatOfflineSends(scope).length > 0
      if (!scope || (!holding && !waiting && !isDraining(scope))) {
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
        ...(targetSelection ? { targetSelection } : {}),
        // The agent may come back in a new conversation, so it goes only when the person sends it there.
        ...(agentGone ? { paused: 'agent-gone' as const } : {})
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
      intent?.onQueued?.()
      // A queued message is a sent one to the user, so the terminal's History offers it too.
      recordTerminalInputHistory(text, 'chat')
      return true
    },
    [holding, agentGone, isDraining, readTargetSelection, scope, send]
  )

  const sendNow = useCallback(
    async (id: string) => {
      if (!scope || !ready) {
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
    sends,
    ready,
    lockReason,
    composerLock: {
      disabled: lockReason === 'waiting',
      offline: lockReason === 'disconnected' || lockReason === 'agent-exited'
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
