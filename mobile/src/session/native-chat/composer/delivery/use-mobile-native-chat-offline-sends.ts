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
import { consumeSubmittedMobileAnnotations } from '../annotations/mobile-native-chat-annotations'
import {
  privateDraft,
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
import { useMobileOfflineQueuedEdit } from './use-mobile-offline-queued-edit'
import { hasStructuredMobileNativeChatInFlightSend } from './mobile-native-chat-in-flight-sends'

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

/** Sends typed while the desktop is out wait here, in order, and go once the chat can send again. */
export function useMobileNativeChatOfflineQueue(args: {
  scope: string | null
  structuredSessionId?: string | null
  /** The input lock as the chat reports it; the queue settles it for the composer too. */
  inputLockReason: MobileNativeChatInputLockReason | null
  /** Not yet: a structured chat hasn't loaded its session (no fence to send with), or a terminal agent waits on a prompt, shown or folded away, that queued text would answer. */
  held: boolean
  send: Send
  /** Snapshots the active staged target when queueing a message while offline. */
  readTargetSelection?: () => StructuredAgentSessionTargetSelection | undefined
}): MobileNativeChatOfflineQueue {
  const { scope, inputLockReason, held, send, readTargetSelection } = args
  const lockReason = useSettledMobileNativeChatInputLock(inputLockReason)
  // Settling counts too: a chat that is just back takes a send as the drain does, not into a stale chat.
  const offline = inputLockReason === 'disconnected' || lockReason === 'disconnected'
  // Wait out the settle too, so a connection that blinks back doesn't send into a stale chat.
  const ready = inputLockReason === null && lockReason === null && !held
  const sends = useMobileNativeChatOfflineSends(scope)
  const { begin: edit, editor } = useMobileOfflineQueuedEdit(scope, sends)
  const active = useRef(args)
  useLayoutEffect(() => {
    active.current = args
  }, [args])

  // A journal echo can remove the sending row before its request returns.
  const draining = useRef<MobileNativeChatDraftDestination[]>([])
  const [drained, finishDrain] = useReducer((count: number) => count + 1, 0)
  const isDraining = useCallback(
    (target: string) => draining.current.some((entry) => entry.active && entry.scope === target),
    []
  )

  const dispatch = useCallback(
    async (target: string, id: string, manual = false): Promise<boolean> => {
      if (target !== active.current.scope || isDraining(target)) {
        return false
      }
      const queued = beginMobileNativeChatOfflineSend(target, id, manual)
      if (!queued) {
        return false
      }
      if (
        queued.targetUnavailable ||
        (queued.targetSelection && active.current.structuredSessionId === null) ||
        (queued.sessionId && queued.sessionId !== active.current.structuredSessionId)
      ) {
        settleMobileNativeChatOfflineSend(target, id, false)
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
        sent = await active.current.send(queued.text, {
          ...(queued.alternate ? { alternate: true } : {}),
          ...(queued.goal ? { goal: true } : {}),
          ...(queued.targetSelection ? { targetSelection: queued.targetSelection } : {}),
          queued,
          fromOfflineQueue: true,
          omitFromHistory: queued.omitFromHistory,
          onHandBack: putBack
        })
      } finally {
        // An unresolved structured send still owns its queue position until the journal or hand-back settles it.
        const structuredInFlight = hasStructuredMobileNativeChatInFlightSend(
          destination.scope,
          queued.id
        )
        if (!sent || handedBack || !structuredInFlight) {
          settleMobileNativeChatOfflineSend(destination.scope, queued.id, sent && !handedBack)
        }
        draining.current = draining.current.filter((entry) => entry !== destination)
        finishDrain()
      }
      return sent
    },
    [isDraining]
  )

  useEffect(() => {
    const head = sends[0]
    if (ready && scope && head && !head.paused && !head.sending && !head.editKey) {
      void dispatch(scope, head.id)
    }
  }, [dispatch, drained, ready, scope, sends])

  const queueSend = useCallback<Send>(
    async (text, intent) => {
      // Behind anything already queued, paused or not, so messages reach the agent in the order sent.
      const waiting = readMobileNativeChatOfflineSends(scope).length > 0
      const omitFromHistory = Boolean(
        intent?.annotations ||
        intent?.omitFromHistory ||
        intent?.queued?.omitFromHistory ||
        (!intent?.queued && privateDraft(scope))
      )
      const picked =
        omitFromHistory && !intent?.queued
          ? (intent?.targetSelection ?? readTargetSelection?.())
          : undefined
      if (!scope || (!offline && !waiting && !isDraining(scope))) {
        const accepted = await send(
          text,
          omitFromHistory
            ? { ...intent, omitFromHistory, ...(picked ? { targetSelection: picked } : {}) }
            : intent
        )
        if (accepted && !omitFromHistory) {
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
        : (picked ??
          intent?.targetSelection ??
          readTargetSelection?.() ??
          (draftTarget && {
            agent: draftTarget.agent,
            ...(draftTarget.options && { options: draftTarget.options }),
            ...(draftTarget.permissionMode && { permissionMode: draftTarget.permissionMode })
          }))
      queueMobileNativeChatOfflineSend(scope, {
        text,
        ...(intent?.annotations
          ? {
              submittedNotes: intent.annotations.items.map(({ id, updatedAt }) => ({
                id,
                updatedAt
              }))
            }
          : {}),
        ...(omitFromHistory ? { omitFromHistory: true } : {}),
        ...(targetSelection && args.structuredSessionId
          ? { sessionId: args.structuredSessionId }
          : {}),
        ...(intent?.alternate ? { alternate: true } : {}),
        ...(intent?.goal ? { goal: true } : {}),
        images: [...images],
        files: [...files],
        skills: own ? [...own.skills] : readMobileNativeChatPickedSkills(scope),
        skillOrigin: own ? own.skillOrigin : readMobileNativeChatSkillOrigin(scope),
        ...(targetSelection ? { targetSelection } : {})
      })
      if (!own) {
        const submittedText = intent?.annotations ? intent.annotations.composerText : text
        const submittedNotes = intent?.annotations?.items ?? []
        updateMobileNativeChatDraftInputs(
          scope,
          (current) => ({
            ...current,
            images: [],
            files: [],
            annotations:
              submittedNotes.length > 0
                ? consumeSubmittedMobileAnnotations(current.annotations, submittedNotes)
                : current.annotations
          }),
          submittedNotes.length > 0 ? 'both' : 'draft'
        )
        clearMobileNativeChatDraftForSend(
          scope,
          readMobileNativeChatDraftEditGeneration(scope),
          submittedText,
          readMobileNativeChatBoxQuestion(scope)
        )
      }
      intent?.onQueued?.()
      // Terminal History is shared across workspaces. Keep annotated messages in their chat.
      if (!omitFromHistory) {
        recordTerminalInputHistory(text, 'chat')
      }
      return true
    },
    [isDraining, offline, readTargetSelection, scope, send, args.structuredSessionId]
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
