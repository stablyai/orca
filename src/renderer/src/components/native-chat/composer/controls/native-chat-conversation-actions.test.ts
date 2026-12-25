import { describe, expect, it } from 'vitest'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { runNativeChatConversationCommand } from './native-chat-conversation-actions'

type CommandItem = Extract<NativeChatPickerItem, { kind: 'command' }>

describe('runNativeChatConversationCommand', () => {
  it('dispatches clear and compact placed after the picker result limit', () => {
    const commands = [
      ...Array.from({ length: 60 }, (_, index) => ({ name: `cmd-${index}` })),
      { name: 'clear' },
      { name: 'compact' }
    ]
    const dispatched: CommandItem[] = []
    const dispatch = (item: CommandItem): void => {
      dispatched.push(item)
    }

    runNativeChatConversationCommand(commands, 'clear', dispatch)
    runNativeChatConversationCommand(commands, 'compact', dispatch)

    expect(dispatched).toEqual([
      expect.objectContaining({ kind: 'command', name: 'clear', token: '/clear' }),
      expect.objectContaining({ kind: 'command', name: 'compact', token: '/compact' })
    ])
  })

  it('does not dispatch a command absent from the catalog', () => {
    const dispatched: CommandItem[] = []
    runNativeChatConversationCommand([{ name: 'model' }], 'clear', (item) => {
      dispatched.push(item)
    })
    expect(dispatched).toEqual([])
  })
})
