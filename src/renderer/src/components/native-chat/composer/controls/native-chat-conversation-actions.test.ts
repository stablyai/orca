import { expect, it } from 'vitest'
import {
  nativeChatCatalogConversationCommands,
  nativeChatConversationButtonsDisabled
} from './native-chat-conversation-actions'

it('enables Clear and Compact only from a truly empty composer', () => {
  expect(
    nativeChatConversationButtonsDisabled({ disabled: false, draft: '', hasAttachments: false })
  ).toBe(false)
})

it('keeps a whitespace-only draft from being cleared by the buttons', () => {
  expect(
    nativeChatConversationButtonsDisabled({ disabled: false, draft: '   ', hasAttachments: false })
  ).toBe(true)
  expect(
    nativeChatConversationButtonsDisabled({
      disabled: false,
      draft: '\n\t ',
      hasAttachments: false
    })
  ).toBe(true)
})

it('keeps a typed draft for the next message instead of running a command over it', () => {
  expect(
    nativeChatConversationButtonsDisabled({
      disabled: false,
      draft: 'ship the release',
      hasAttachments: false
    })
  ).toBe(true)
})

it('keeps attachments with an empty draft, as a typed command refuses them', () => {
  expect(
    nativeChatConversationButtonsDisabled({ disabled: false, draft: '', hasAttachments: true })
  ).toBe(true)
})

it('stays disabled while the composer itself is disabled', () => {
  expect(
    nativeChatConversationButtonsDisabled({ disabled: true, draft: '', hasAttachments: false })
  ).toBe(true)
})

it('offers neither mouse command when the catalog has neither', () => {
  expect(nativeChatCatalogConversationCommands([])).toEqual({ clear: false, compact: false })
  expect(nativeChatCatalogConversationCommands([{ name: 'model' }])).toEqual({
    clear: false,
    compact: false
  })
})

it('offers only Clear when the catalog has no compact', () => {
  expect(nativeChatCatalogConversationCommands([{ name: 'clear' }])).toEqual({
    clear: true,
    compact: false
  })
})

it('offers both when the catalog has clear and compact', () => {
  expect(nativeChatCatalogConversationCommands([{ name: 'clear' }, { name: 'compact' }])).toEqual({
    clear: true,
    compact: true
  })
})
