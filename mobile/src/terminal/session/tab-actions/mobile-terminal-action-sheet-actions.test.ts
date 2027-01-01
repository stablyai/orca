import { describe, expect, it, vi } from 'vitest'
import type { Translate } from '../../../i18n/mobile-i18n'
import { getMobileTerminalActionSheetActions } from './mobile-terminal-action-sheet-actions'

// Node test runtime has no native icon package; the action list only holds the icon references.
vi.mock('lucide-react-native', () => ({
  Copy: 'Copy',
  Eraser: 'Eraser',
  Monitor: 'Monitor',
  Pencil: 'Pencil',
  Smartphone: 'Smartphone'
}))

const t: Translate = (_key, fallback) => fallback

describe('getMobileTerminalActionSheetActions', () => {
  it('copies the terminal handle from the Copy Terminal ID action', () => {
    const onCopyTerminalId = vi.fn()
    const actions = getMobileTerminalActionSheetActions({
      target: { handle: 'term_1' },
      tabs: [{ type: 'terminal', id: 'tab-1', terminal: 'term_1' }],
      isTabChatView: () => false,
      nativeChatTranscriptIsLocalReadable: false,
      onToggleChat: () => {},
      chatContinuationActions: [],
      isPhoneMode: () => false,
      onToggleDisplayMode: () => {},
      onRename: () => {},
      onCopyTerminalId,
      onClear: () => {},
      t
    })
    const copy = actions.find((action) => action.id === 'copyTerminalId')
    expect(copy?.label).toBe('Copy Terminal ID')
    copy?.onPress()
    expect(onCopyTerminalId).toHaveBeenCalledWith('term_1')
  })
})
