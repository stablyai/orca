import { Keyboard } from 'lucide-react'
import { toast } from 'sonner'

import { formatKeybindingList } from '../../../../shared/keybindings/formatting'
import {
  getEffectiveKeybindingsForAction,
  isKeybindingPotentialTerminalConflict
} from '../../../../shared/keybindings/effective'
import { getKeybindingDefinition } from '../../../../shared/keybindings/definitions'
import type { KeybindingActionId, KeybindingOverrides } from '../../../../shared/keybindings/types'
import { useAppStore } from '../../store/index'
import { translate } from '@/i18n/i18n'
import { localizedKeybindingTitle } from '@/components/settings/shortcuts/keybinding-title-copy'
import { FOOTER_ACTION_CLASS_NAMES } from './toast-action-layout'

const STORAGE_PREFIX = 'orca.terminalShortcutCapturedNotice.'
const NOTICE_DURATION_MS = 20_000

function hasShownNotice(actionId: KeybindingActionId): boolean {
  try {
    return localStorage.getItem(`${STORAGE_PREFIX}${actionId}`) === 'true'
  } catch {
    return false
  }
}

function markNoticeShown(actionId: KeybindingActionId): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${actionId}`, 'true')
  } catch {
    // Ignore storage failures; the notification still gives the user the path.
  }
}

function openShortcutSettings(): void {
  const store = useAppStore.getState()
  store.openSettingsPage()
  store.openSettingsTarget({
    pane: 'shortcuts',
    repoId: null,
    sectionId: 'terminal-shortcut-policy'
  })
}

export function showTerminalShortcutCaptureNotification({
  actionId,
  platform,
  keybindings
}: {
  actionId: KeybindingActionId
  platform: NodeJS.Platform
  keybindings?: KeybindingOverrides
}): void {
  const definition = getKeybindingDefinition(actionId)
  if (!definition || !isKeybindingPotentialTerminalConflict(definition)) {
    return
  }
  if (hasShownNotice(actionId)) {
    return
  }
  markNoticeShown(actionId)

  const bindingLabel = formatKeybindingList(
    getEffectiveKeybindingsForAction(actionId, platform, keybindings),
    platform
  )
  toast.message(
    translate(
      'auto.lib.terminal.shortcut.capture.notification.141ad6c004',
      'Terminal shortcut handled'
    ),
    {
      description: `${localizedKeybindingTitle(definition)} (${bindingLabel})`,
      // Allow reading time for one-time shortcut rebinding without making the toast persistent.
      duration: NOTICE_DURATION_MS,
      dismissible: true,
      classNames: FOOTER_ACTION_CLASS_NAMES,
      icon: <Keyboard className="size-4 text-muted-foreground" />,
      action: {
        label: translate(
          'auto.lib.terminal.shortcut.capture.notification.b0536028c9',
          'Open Shortcuts'
        ),
        onClick: openShortcutSettings
      }
    }
  )
}
