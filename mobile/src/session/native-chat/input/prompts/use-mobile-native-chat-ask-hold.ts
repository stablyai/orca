import { useEffect, useMemo, useRef, useState } from 'react'
import {
  nativeChatAnswerEditedAway,
  type NativeChatAnswerOperation,
  type NativeChatAnswerSendHooks,
  type NativeChatAnswerSource
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import { createNativeChatAnswerGivenBackHook } from '../../../../../../src/shared/native-chat/input/questions/use-native-chat-answer-given-back'

const NO_SUBMISSIONS: NativeChatAnswerSource['submissions'] = []

const useNativeChatAnswerGivenBack = createNativeChatAnswerGivenBackHook({ useEffect, useMemo })

/** An ask card's answer or cancel, held from Send until the shared rule gives its question back. */
export function useMobileNativeChatAskHold(source: NativeChatAnswerSource | undefined): {
  held: boolean
  /** The answer's or cancel's request is still out. */
  sending: boolean
  /** Read from the live operation, so a tap in the same frame as Send sees it before it renders. */
  requestOut: () => boolean
  answer: (send: (hooks: NativeChatAnswerSendHooks) => Promise<boolean>) => Promise<void>
  cancel: (run: () => Promise<boolean>) => Promise<void>
} {
  const [operation, setOperation] = useState<NativeChatAnswerOperation | null>(null)
  const operationRef = useRef<NativeChatAnswerOperation | null>(null)
  const givenBack = useNativeChatAnswerGivenBack([operation, setOperation], {
    submissions: source?.submissions ?? NO_SUBMISSIONS,
    queuedCards: source?.queuedCards,
    working: source?.working === true
  })
  const held =
    operation !== null &&
    !givenBack &&
    !(source && nativeChatAnswerEditedAway(operation, source.queuedCards, source.submissions))
  const start = (): NativeChatAnswerOperation => {
    const current: NativeChatAnswerOperation = { inFlight: true }
    operationRef.current = current
    setOperation(current)
    return current
  }
  // Only the newest operation writes; `kept` false gives the question back.
  const update = (current: NativeChatAnswerOperation, kept: boolean): void => {
    if (operationRef.current === current) {
      operationRef.current = kept ? current : null
      setOperation((active) => (kept && active ? { ...active, ...current } : null))
    }
  }
  return {
    held,
    sending: operation?.inFlight === true && held,
    requestOut: () => operationRef.current?.inFlight === true,
    answer: async (send) => {
      const current = start()
      let accepted = false
      try {
        accepted = await send({
          onCreated: (id) => {
            current.clientMessageId = id
            update(current, true)
          },
          onUnconfirmed: () => {
            current.unconfirmed = true
            update(current, true)
          }
        })
      } finally {
        current.inFlight = false
        // An answer that never reached the host, or one with no message to wait on, gives its question back.
        update(current, accepted && current.clientMessageId !== undefined)
      }
    },
    cancel: async (run) => {
      const current = start()
      try {
        await run()
      } finally {
        update(current, false)
      }
    }
  }
}
