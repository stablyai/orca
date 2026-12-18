import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useCallback, useEffect, useInsertionEffect, useRef, useState, type RefObject } from 'react'
import { isDictationUnderway, type DictationSession } from './dictation-session-machine'
import { dispatchDictationControl } from './dictation-control-events'
import { getDictationComposerTarget } from './dictation-composer-registry'
import {
  type DictationInsertionTarget,
  focusedDictationComposer,
  pressDictationTerminalEnter
} from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { getUtf8ByteLength } from '../../../../shared/text/utf8-byte-limits'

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

/**
 * A composer's Send: while it's being dictated into, it waits for the last words to land and render,
 * then sends them too.
 */
export function useSendAfterDictation<Intent>(
  root: RefObject<HTMLElement | null>,
  sendMessage: (intent?: Intent) => void,
  scopeKey?: string
): (intent?: Intent) => void {
  const [pending, setPending] = useState<{ intent?: Intent; scopeKey?: string } | null>(null)
  const released = useRef<typeof pending>(null)
  const waiting = useRef(false)
  const queued = useRef(false)
  useInsertionEffect(
    () => () => {
      if (waiting.current) {
        waiting.current = false
        toast.message(
          translate(
            'auto.components.dictation.queued-send.canceled',
            'Send canceled because you left the draft. Your text is still saved as a draft.'
          )
        )
      }
    },
    []
  )
  // Why insertion: a chat hidden by Activity still commits this render but runs no other effects until shown; use-dictation-queued-send.test.tsx guards this across React upgrades.
  useInsertionEffect(() => {
    if (pending && released.current !== pending) {
      released.current = pending
      if (pending.scopeKey !== scopeKey) {
        return
      }
      // The send updates state, which an insertion effect may not.
      queueMicrotask(() => {
        if (waiting.current) {
          waiting.current = false
          sendMessage(pending.intent)
        }
      })
    }
  }, [pending, scopeKey, sendMessage])
  return (intent) => {
    const queue = (): void => {
      queued.current = false
      if (!waiting.current) {
        return
      }
      setPending({ intent, scopeKey })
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

/** Chat Enter finishes for review. Explicit Send and terminal Enter wait for delivery. */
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
      const kept = keptRef.current
      if (kept && !kept.target && sessionRef.current.sessionId !== null) {
        const composer = getDictationComposerTarget(root)
        if (composer && composer.scopeKey === scopeKey) {
          kept.target = { kind: 'composer', ...composer, root }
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

  const handleEnter = useCallback(
    ({ target: eventTarget }: KeyboardEvent): boolean => {
      const kept = keptRef.current
      const target = kept?.target
      if (sessionRef.current.sessionId === null || !kept) {
        return false
      }
      if (!target || target.kind === 'composer') {
        const editor =
          eventTarget instanceof HTMLElement &&
          (eventTarget.isContentEditable || eventTarget instanceof HTMLTextAreaElement)
        const focused = editor ? focusedDictationComposer() : null
        const sameDraft =
          focused && (!target || matchesComposer(target, focused.root, focused.scopeKey))
        if (!sameDraft && !(target && eventTarget === document.body)) {
          return false
        }
        dispatchDictationControl('stop')
        return true
      }
      // Only the pane's own terminal input: its search box and chat cover are portaled into the pane too.
      return (
        target.kind === 'terminal' &&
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
    [keptRef, queue, sessionRef]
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
      const stillQueued = (): boolean => sessionRef.current.run === run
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
