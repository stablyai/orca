import { useCallback } from 'react'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { browserCapturePasteTarget, browserInsertText } from './mobile-browser-command-operations'
import type { SendBrowserRequest } from './use-mobile-browser-request'

export function useMobileBrowserTextInput(
  sendBrowserRequest: SendBrowserRequest,
  reportTypingFailure: (unconfirmed: boolean) => void
) {
  const sendText = useCallback(
    async (text: string, fieldToken?: string): Promise<boolean> => {
      let unconfirmed = false
      const result = await sendBrowserRequest(
        async (rpc, page, options) => {
          try {
            browserInsertText.interpret(
              await browserInsertText.request(
                rpc,
                fieldToken ? { ...page, paste: { fieldToken, text } } : { ...page, text },
                options
              )
            )
            return true
          } catch (error) {
            unconfirmed = isRpcDeliveryUnknown(error)
            throw error
          }
        },
        { suppressError: true }
      )
      if (result === null) {
        reportTypingFailure(unconfirmed)
      }
      return result !== null
    },
    [reportTypingFailure, sendBrowserRequest]
  )

  const preparePaste = useCallback(async () => {
    const fieldToken = await sendBrowserRequest(
      async (rpc, page, options) =>
        browserCapturePasteTarget.interpret(
          await browserCapturePasteTarget.request(rpc, { ...page, paste: 'capture' }, options)
        ).fieldToken,
      { suppressError: true }
    )
    return async (text: string) => {
      if (typeof fieldToken !== 'string') {
        reportTypingFailure(false)
        // The paste was skipped before insertion, so the input queue can keep the keyboard open.
        return true
      }
      return sendText(text, fieldToken)
    }
  }, [reportTypingFailure, sendBrowserRequest, sendText])

  return { sendText, preparePaste }
}
