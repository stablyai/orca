import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useCallback, useEffect, useInsertionEffect, useRef, useState, type RefObject } from 'react'
import { isDictationUnderway, type DictationSession } from './dictation-session-machine'
import { dispatchDictationControl } from './dictation-control-events'
import {
  followDictationDraft,
  getDictationComposerTarget
} from '@/store/slices/dictation/dictation-composer-registry'
import {
  type DictationInsertionTarget,
  pressDictationTerminalEnter
} from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { getUtf8ByteLength } from '../../../../shared/text/utf8-byte-limits'
import {
  offerComposerAutoSend,
  useDictationAutoSend,
  type AutoSendHandoff
} from './use-dictation-auto-send'

export type DictationQueuedSendKind = 'chat' | 'terminal'

type QueuedSend = (stillQueued: () => boolean) => void | Promise<void>

// A draft can remount in a new element, and an element can be reused for another draft.
function matchesComposer(
  target: Extract<DictationInsertionTarget, { kind: 'composer' }>,
  root: HTMLElement,
  scopeKey?: string
): boolean {
  return target.scopeKey ? target.scopeKey === scopeKey : target.root === root
}

type ComposerSendQueue = (
  root: HTMLElement,
  scopeKey: string | undefined,
  send: () => void,
  cancel: () => void
) => boolean
let composerSendQueue: ComposerSendQueue | null = null

function toastSendCanceled(): void {
  toast.message(
    translate(
      'auto.components.dictation.queued-send.canceled',
      'Send canceled because you left the draft. Your text is still saved as a draft.'
    )
  )
}

/**
 * A composer's Send: while it's being dictated into, it waits for the last words to land and render,
 * then sends them too. `sendUnshown` sends this draft once the composer shows another; false keeps it.
 * With `autoSendTo`, the conversation it sends to, "Send when dictation ends" presses it; a different
 * conversation there ends the countdown and keeps the draft, never sending it unshown.
 */
export function useSendAfterDictation<Intent>(
  root: RefObject<HTMLElement | null>,
  sendMessage: (intent?: Intent) => void,
  scopeKey?: string,
  sendUnshown?: (intent?: Intent) => Promise<boolean>,
  autoSendTo: string | null = null
): (intent?: Intent) => void {
  const [pending, setPending] = useState<{
    intent?: Intent
    scopeKey?: string
    sendUnshown?: typeof sendUnshown
    handoff?: AutoSendHandoff
    /** The conversation an automatic send was handed over for. */
    destination?: string
  } | null>(null)
  const released = useRef<typeof pending>(null)
  // The countdown's send until this composer's render claims it.
  const handoffRef = useRef<AutoSendHandoff | null>(null)
  const waiting = useRef(false)
  const queued = useRef(false)
  useInsertionEffect(
    () => () => {
      if (waiting.current) {
        waiting.current = false
        toastSendCanceled()
      }
    },
    []
  )
  // Why insertion: a chat hidden by Activity still commits this render but runs no other effects until shown; use-dictation-queued-send.test.tsx guards this across React upgrades.
  useInsertionEffect(() => {
    if (pending && released.current !== pending) {
      released.current = pending
      const { handoff } = pending
      if (handoff) {
        // This commit may also bring a new conversation, before the registration's cleanup can revoke it.
        if (pending.destination !== autoSendTo) {
          handoff.dispose()
        } else if (handoff.claim()) {
          queueMicrotask(() => sendMessage())
        }
        return
      }
      // The send updates state, which an insertion effect may not.
      queueMicrotask(() => {
        if (!waiting.current) {
          return
        }
        waiting.current = false
        if (pending.scopeKey === scopeKey) {
          sendMessage(pending.intent)
          return
        }
        // `sendMessage` now belongs to another draft; only the pressed draft's own sender may send it.
        void (pending.sendUnshown?.(pending.intent) ?? Promise.resolve(false)).then((sent) => {
          if (!sent) {
            toastSendCanceled()
          }
        })
      })
    }
  }, [pending, scopeKey, sendMessage, autoSendTo])
  const dropPendingAutoSend = useCallback(() => {
    handoffRef.current?.dispose()
    handoffRef.current = null
  }, [])
  useEffect(() => {
    const element = root.current
    if (autoSendTo === null || !element) {
      return
    }
    const unregister = offerComposerAutoSend(element, (handoff) => {
      dropPendingAutoSend()
      handoffRef.current = handoff
      setPending({ handoff, destination: autoSendTo })
    })
    return () => {
      unregister()
      dropPendingAutoSend()
    }
  }, [root, autoSendTo, dropPendingAutoSend])
  return (intent) => {
    // An explicit Send replaces a countdown send still waiting for this render.
    dropPendingAutoSend()
    const queue = (): void => {
      queued.current = false
      if (!waiting.current) {
        return
      }
      setPending({ intent, scopeKey, sendUnshown })
    }
    const cancel = (): void => {
      if (queued.current) {
        queued.current = false
        waiting.current = false
      }
    }
    if (root.current && composerSendQueue?.(root.current, scopeKey, queue, cancel)) {
      queued.current = true
      waiting.current = true
    } else {
      sendMessage(intent)
    }
  }
}

async function sendIfStillQueued(
  send: QueuedSend,
  landed: boolean,
  stillQueued: () => boolean
): Promise<void> {
  if (landed && stillQueued()) {
    await send(stillQueued)
  }
}

/** The composer handles its own Enter. Both chat and terminal sends wait for delivery. */
export function useDictationQueuedSend(
  sessionRef: RefObject<DictationSession>,
  keptRef: RefObject<DictationKeptRecording | null>
) {
  const queuedRef = useRef<{ run: number; send: QueuedSend; cancel?: () => void } | null>(null)
  const [queuedKind, setQueuedKind] = useState<DictationQueuedSendKind | null>(null)
  const { endCountdown, dropAutoSend, watchFromStop, countDown, ...autoSend } =
    useDictationAutoSend(keptRef)

  const queue = useCallback(
    (kind: DictationQueuedSendKind, send: QueuedSend, cancel?: () => void): boolean => {
      const { phase, run, sessionId } = sessionRef.current
      if (sessionId === null || !(isDictationUnderway(phase) || phase === 'stopping')) {
        return false
      }
      queuedRef.current?.cancel?.()
      queuedRef.current = { run, send, cancel }
      setQueuedKind(kind)
      endCountdown()
      dispatchDictationControl('stop')
      return true
    },
    [sessionRef, endCountdown]
  )

  useEffect(() => {
    composerSendQueue = (root, scopeKey, send, cancel) => {
      const kept = keptRef.current
      if (kept && !kept.target && sessionRef.current.sessionId !== null) {
        const composer = getDictationComposerTarget(root)
        if (composer && composer.scopeKey === scopeKey) {
          kept.target = { kind: 'composer', ...composer, root }
          followDictationDraft(kept.target)
        }
      }
      const target = kept?.target
      if (target?.kind !== 'composer') {
        return false
      }
      return matchesComposer(target, root, scopeKey) && queue('chat', send, cancel)
    }
    return () => {
      composerSendQueue = null
    }
  }, [keptRef, queue, sessionRef])

  useEffect(
    () => () => {
      queuedRef.current = null
    },
    []
  )

  const handleEnter = useCallback(
    ({ target: eventTarget }: KeyboardEvent): boolean => {
      const kept = keptRef.current
      const target = kept?.target
      // Only the pane's own terminal input: its search box and chat cover are portaled into the pane too.
      return (
        kept !== null &&
        target?.kind === 'terminal' &&
        eventTarget instanceof HTMLElement &&
        eventTarget.classList.contains('xterm-helper-textarea') &&
        eventTarget.closest('.pane[data-pane-id]') === target.pane &&
        queue('terminal', (stillQueued) =>
          // Runs after delivery settles, so the landed text is everything the pane must ingest first.
          pressDictationTerminalEnter(
            target,
            stillQueued,
            getUtf8ByteLength(kept.deliver.landedText())
          )
        )
      )
    },
    [keptRef, queue]
  )

  const clear = useCallback(() => {
    queuedRef.current?.cancel?.()
    queuedRef.current = null
    setQueuedKind(null)
    dropAutoSend()
  }, [dropAutoSend])

  /** Drops the send once the session is gone, and watches for a takeover from Stop on. */
  const follow = useCallback(
    (session: DictationSession): void => {
      if (session.phase === 'idle' || session.phase === 'error') {
        clear()
      } else if (session.phase === 'stopping') {
        watchFromStop(session)
      }
    },
    [clear, watchFromStop]
  )

  /** Runs this session's queued send once its words land, none if any went to the clipboard; the pill waits for it. */
  const release = useCallback(
    async (run: number, confirmed: boolean): Promise<void> => {
      const delivery = keptRef.current?.deliver
      if (!delivery || sessionRef.current.run !== run) {
        return
      }
      const landed = await delivery.settled()
      // A cancel or failure while the words were landing drops the send.
      const stillQueued = (): boolean => sessionRef.current.run === run
      const complete = confirmed && landed && !!delivery.landedText().trim()
      if (!keptRef.current?.cutOff && queuedRef.current?.run !== run && complete && stillQueued()) {
        const handOff = await countDown(run)
        if (handOff) {
          queuedRef.current = { run, send: handOff }
        }
      }
      const queued = queuedRef.current
      if (queued?.run !== run) {
        return
      }
      await sendIfStillQueued(queued.send, complete, stillQueued).finally(() => {
        // A later session may have queued its own send meanwhile; leave that one alone.
        if (queuedRef.current === queued) {
          clear()
        }
      })
    },
    [keptRef, sessionRef, clear, countDown]
  )

  return { queuedKind, handleEnter, release, follow, ...autoSend }
}
