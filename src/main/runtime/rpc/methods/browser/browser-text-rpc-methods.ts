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
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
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
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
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
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: KeyboardInsert,
    handler: async (params, { runtime }) => {
      await assertRpcClipboardTextWriteWithinLimit(params.text)
      return runtime.browserKeyboardInsertText(params)
    }
  })
]
