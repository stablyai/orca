import { useCallback, useEffect, useInsertionEffect, useRef, useState, type RefObject } from 'react'
import { isDictationUnderway, type DictationSession } from './dictation-session-machine'
import { dispatchDictationControl } from './dictation-control-events'
import { pressDictationTerminalEnter } from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { getUtf8ByteLength } from '../../../../shared/text/utf8-byte-limits'

export type DictationQueuedSendKind = 'chat' | 'terminal'

type QueuedSend = (stillQueued: () => boolean) => void | Promise<void>

type ComposerSendQueue = (root: HTMLElement, draftScope: string | null, send: () => void) => boolean
let composerSendQueue: ComposerSendQueue | null = null

/**
 * A composer's Send: while it's being dictated into, it waits for the last words to land and render,
 * then sends them too.
 */
export function useSendAfterDictation<Intent>(
  root: RefObject<HTMLElement | null>,
  sendMessage: (intent?: Intent) => void,
  draftScope?: string | null
): (intent?: Intent) => void {
  const pendingRef = useRef<{ intent?: Intent } | null>(null)
  const [landedTick, setLandedTick] = useState(0)
  // Why insertion: a chat hidden by Activity still commits this render but runs no other effects until shown; use-dictation-queued-send.test.tsx guards this across React upgrades.
  useInsertionEffect(() => {
    const pending = pendingRef.current
    pendingRef.current = null
    if (pending) {
      // The send updates state, which an insertion effect may not.
      queueMicrotask(() => sendMessage(pending.intent))
    }
  }, [landedTick, sendMessage])
  return (intent) => {
    const queue = (): void => {
      pendingRef.current = { intent }
      setLandedTick((tick) => tick + 1)
    }
    const element = root.current
    const scope = draftScope ?? element?.dataset.nativeChatComposerScope ?? null
    if (!element || !composerSendQueue?.(element, scope, queue)) {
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

/** Enter or Send during a dictation stops it, then sends once its words have landed. */
export function useDictationQueuedSend(
  sessionRef: RefObject<DictationSession>,
  keptRef: RefObject<DictationKeptRecording | null>
) {
  const queuedRef = useRef<{ run: number; send: QueuedSend } | null>(null)
  const [queuedKind, setQueuedKind] = useState<DictationQueuedSendKind | null>(null)

  const queue = useCallback(
    (kind: DictationQueuedSendKind, send: QueuedSend): boolean => {
      const { phase, run, sessionId } = sessionRef.current
      if (sessionId === null || !(isDictationUnderway(phase) || phase === 'stopping')) {
        return false
      }
      queuedRef.current = { run, send }
      setQueuedKind(kind)
      dispatchDictationControl('stop')
      return true
    },
    [sessionRef]
  )

  useEffect(() => {
    composerSendQueue = (root, draftScope, send) => {
      const target = keptRef.current?.target
      return (
        target?.kind === 'composer' &&
        target.root === root &&
        (target.draftScope ?? root.dataset.nativeChatComposerScope ?? null) === draftScope &&
        queue('chat', send)
      )
    }
    return () => {
      composerSendQueue = null
    }
  }, [keptRef, queue])

  /** Plain Enter typed in the pane being dictated into; true when it's held until the words land. */
  const queueTerminalEnter = useCallback(
    (eventTarget: EventTarget | null): boolean => {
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
    queuedRef.current = null
    setQueuedKind(null)
  }, [])

  /** Runs this session's queued send once its words land, none if any went to the clipboard; the pill waits for it. */
  const release = useCallback(
    async (run: number): Promise<void> => {
      const queued = queuedRef.current
      const delivery = keptRef.current?.deliver
      if (queued?.run !== run || !delivery) {
        clear()
        return
      }
      const landed = await delivery.settled()
      // A cancel or failure while the words were landing drops the send.
      const stillQueued = (): boolean => sessionRef.current.run === run
      await sendIfStillQueued(queued.send, landed, stillQueued).finally(() => {
        // A later session may have queued its own send meanwhile; leave that one alone.
        if (queuedRef.current === queued) {
          clear()
        }
      })
    },
    [keptRef, sessionRef, clear]
  )

  return { queuedKind, queueTerminalEnter, release, clear }
}
