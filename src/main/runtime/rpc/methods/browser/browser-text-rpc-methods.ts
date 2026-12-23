import { defineMethod } from '../../core'
import { assertRpcClipboardTextWriteWithinLimit } from '../../clipboard/rpc-clipboard-text-validation'
import {
  Fill,
  KeyboardInsert,
  Type
} from '../../../../../shared/rpc-contract/browser/browser-params'

export const BROWSER_TEXT_METHODS = [
  defineMethod({
    name: 'browser.fill',
    permission: 'workspace',
    share: 'not-shared',
    params: Fill,
    handler: async (params, { runtime }) => {
      await assertRpcClipboardTextWriteWithinLimit(params.value)
      return runtime.browserFill(params)
    }
  }),
  defineMethod({
    name: 'browser.type',
    permission: 'workspace',
    share: 'not-shared',
    params: Type,
    handler: async (params, { runtime }) => {
      await assertRpcClipboardTextWriteWithinLimit(params.input)
      return runtime.browserType(params)
    }
  }),
  defineMethod({
    name: 'browser.keyboardInsertText',
    permission: 'workspace',
    share: 'not-shared',
    params: KeyboardInsert,
    handler: async (params, { runtime }) => {
      if ('text' in params) {
        await assertRpcClipboardTextWriteWithinLimit(params.text)
      } else if (params.paste !== 'capture') {
        await assertRpcClipboardTextWriteWithinLimit(params.paste.text)
      }
      return runtime.browserKeyboardInsertText(params)
    }
  })
]
