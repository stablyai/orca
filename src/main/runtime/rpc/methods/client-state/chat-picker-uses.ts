import { UiRecordChatPickerUse } from '#shared/rpc-contract/client-ui/client-ui-chat-picker-uses-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod } from '../../core'

/** The commands and skills used from chat, counted on this computer for the `/` menu's Top section. */
export const CHAT_PICKER_USES_METHODS = [
  defineMethod({
    name: 'ui.getChatPickerUses',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }): RpcResultByMethod['ui.getChatPickerUses'] =>
      runtime.parts.commands.clientUi.readChatPickerUses()
  }),
  defineMethod({
    name: 'ui.recordChatPickerUse',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UiRecordChatPickerUse,
    handler: (params, { runtime }): RpcResultByMethod['ui.recordChatPickerUse'] =>
      runtime.parts.commands.clientUi.recordChatPickerUse(params)
  }),
  defineMethod({
    name: 'ui.clearChatPickerUses',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }): RpcResultByMethod['ui.clearChatPickerUses'] => {
      runtime.parts.commands.clientUi.clearChatPickerUses()
      return { ok: true }
    }
  })
]
