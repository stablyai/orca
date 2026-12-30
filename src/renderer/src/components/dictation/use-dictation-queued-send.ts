import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useCallback, useEffect, useInsertionEffect, useRef, useState, type RefObject } from 'react'
import { isDictationUnderway, type DictationSession } from './dictation-session-machine'
import { dispatchDictationControl } from './dictation-control-events'
import {
  dictationAnswerIn,
  followDictationDraft,
  getDictationComposerTarget
} from '@/store/slices/dictation/dictation-composer-registry'
import {
  type DictationInsertionTarget,
  pressDictationTerminalEnter
} from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { getUtf8ByteLength } from '../../../../shared/text/utf8-byte-limits'

/** `answer` waits without sending yet: it opens the next question. */
export type DictationQueuedSendKind = 'chat' | 'terminal' | 'answer'

type QueuedSend = (stillQueued: () => boolean) => void | Promise<void>

// A draft can remount in a new element, and an element can be reused for another draft.
function matchesComposer(
  target: Extract<DictationInsertionTarget, { kind: 'composer' }>,
  root: HTMLElement,
  scopeKey?: string
): boolean {
  if (target.answer || !target.scopeKey) {
    return target.root === root && target.answer === dictationAnswerIn(root)
  }
  return target.scopeKey === scopeKey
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
 */
export function useSendAfterDictation<Intent>(
  root: RefObject<HTMLElement | null>,
  sendMessage: (intent?: Intent) => void,
  scopeKey?: string,
  sendUnshown?: (intent?: Intent) => Promise<boolean>
): (intent?: Intent) => void {
  const [pending, setPending] = useState<{
    intent?: Intent
    scopeKey?: string
    sendUnshown?: typeof sendUnshown
  } | null>(null)
  const released = useRef<typeof pending>(null)
  const waiting = useRef(false)
  const queued = useRef(false)
  // Without a scope no draft is saved, so the toast would be untrue.
  const savesDraft = useRef(scopeKey !== undefined)
  useInsertionEffect(
    () => () => {
      if (waiting.current) {
        waiting.current = false
        if (savesDraft.current) {
          toastSendCanceled()
        }
      }
    },
    []
  )
  // Why insertion: a chat hidden by Activity still commits this render but runs no other effects until shown; use-dictation-queued-send.test.tsx guards this across React upgrades.
  useInsertionEffect(() => {
    if (pending && released.current !== pending) {
      released.current = pending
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
  }, [pending, scopeKey, sendMessage])
  return (intent) => {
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

  const queue = useCallback(
    (kind: DictationQueuedSendKind, send: QueuedSend, cancel?: () => void): boolean => {
      const { phase, run, sessionId } = sessionRef.current
      if (sessionId === null || !(isDictationUnderway(phase) || phase === 'stopping')) {
        return false
      }
      queuedRef.current?.cancel?.()
      queuedRef.current = { run, send, cancel }
      setQueuedKind(kind)
      dispatchDictationControl('stop')
      return true
    },
    [sessionRef]
  )

  useEffect(() => {
    composerSendQueue = (root, scopeKey, send, cancel) => {
      if (sessionRef.current.sessionId === null) {
        return false
      }
      const kept = keptRef.current
      if (kept && !kept.target) {
        const composer = getDictationComposerTarget(root)
        // An answer takes only words that were spoken for it.
        if (composer && !composer.answer && composer.scopeKey === scopeKey) {
          kept.target = { kind: 'composer', ...composer, root }
          followDictationDraft(kept.target)
        }
      }
      const target = kept?.target
      if (target?.kind !== 'composer') {
        return false
      }
      if (!matchesComposer(target, root, scopeKey)) {
        return false
      }
      return queue(target.answer?.submits?.() === false ? 'answer' : 'chat', send, cancel)
    }
    return () => {
      composerSendQueue = null
    }
  }, [keptRef, queue, sessionRef])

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
  }, [])

  /** Runs this session's queued send once its words land, none if any went to the clipboard; the pill waits for it. */
  const release = useCallback(
    async (run: number, confirmed: boolean): Promise<void> => {
      const delivery = keptRef.current?.deliver
      if (!delivery || sessionRef.current.run !== run) {
        return
      }
      const landed = await delivery.settled()
      const queued = queuedRef.current
      if (queued?.run !== run) {
        return
      }
      // A cancel or failure while the words were landing drops the send.
      const target = keptRef.current?.target
      const stillQueued = (): boolean =>
        sessionRef.current.run === run &&
        !(target?.kind === 'composer' && target.answer?.live === false)
      await sendIfStillQueued(
        queued.send,
        confirmed && landed && !!delivery.landedText().trim(),
        stillQueued
      ).finally(() => {
        // A later session may have queued its own send meanwhile; leave that one alone.
        if (queuedRef.current === queued) {
          clear()
        }
      })
    },
    [keptRef, sessionRef, clear]
  )

  return { queuedKind, handleEnter, release, clear }
}
