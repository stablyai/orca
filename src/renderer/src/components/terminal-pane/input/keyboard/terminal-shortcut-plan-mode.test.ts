import { expect, it } from 'vitest'
import { resolveTerminalShortcutAction } from './terminal-shortcut-policy'

it.each([
  { isMac: true, isWindows: false },
  { isMac: false, isWindows: false },
  { isMac: false, isWindows: true }
])(
  'keeps terminal splits and the scoped Plan shortcut separate ($isMac, $isWindows)',
  (platform) => {
    const context = {
      ...platform,
      keybindings: { 'chat.toggleCodexPlanMode': ['Shift+Tab'] }
    }
    const splitRight = {
      key: 'D',
      code: 'KeyD',
      metaKey: platform.isMac,
      ctrlKey: !platform.isMac,
      altKey: false,
      shiftKey: !platform.isMac
    }
    expect(resolveTerminalShortcutAction(splitRight, context)).toEqual({
      type: 'splitActivePane',
      direction: 'vertical'
    })
    expect(resolveTerminalShortcutAction({ ...splitRight, repeat: true }, context)).toBeNull()
    const splitDown = { ...splitRight, ctrlKey: false, altKey: !platform.isMac, shiftKey: true }
    expect(resolveTerminalShortcutAction(splitDown, context)).toEqual({
      type: 'splitActivePane',
      direction: 'horizontal'
    })
    expect(resolveTerminalShortcutAction({ ...splitDown, repeat: true }, context)).toBeNull()
    expect(
      resolveTerminalShortcutAction(
        {
          ...splitRight,
          key: 'Tab',
          code: 'Tab',
          metaKey: false,
          ctrlKey: false,
          shiftKey: true
        },
        context
      )
    ).toBeNull()
  }
)
