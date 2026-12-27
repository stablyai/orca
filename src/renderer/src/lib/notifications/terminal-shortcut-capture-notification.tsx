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
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

const STORAGE_PREFIX = 'orca.terminalShortcutCapturedNotice.'
const NOTICE_DURATION_MS = 20_000
const pendingNoticeActions = new Set<KeybindingActionId>()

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
  if (hasShownNotice(actionId) || pendingNoticeActions.has(actionId)) {
    return
  }
  pendingNoticeActions.add(actionId)

  const bindingLabel = formatKeybindingList(
    getEffectiveKeybindingsForAction(actionId, platform, keybindings),
    platform
  )
  // Shortcut titles load with the first notice; a once-per-action toast never reloads the app.
  void loadChunkWithRetry(() => import('@/components/settings/shortcuts/keybinding-title-copy'), {
    reloadKey: 'keybinding-title-copy',
    canRecover: () => false
  })
    .then(({ localizedKeybindingTitle }) => {
      markNoticeShown(actionId)
      showNotice(`${localizedKeybindingTitle(definition)} (${bindingLabel})`)
    })
    .catch((error: unknown) => {
      console.error('Failed to show the terminal shortcut notice:', error)
    })
    .finally(() => {
      pendingNoticeActions.delete(actionId)
    })
}

function showNotice(description: string): void {
  // Keep this longer-lived toast compact while showing shortcut and edit path.
  toast.message(
    translate(
      'auto.lib.terminal.shortcut.capture.notification.141ad6c004',
      'Terminal shortcut handled'
    ),
    {
      description,
      // Allow reading time for one-time shortcut rebinding without making the toast persistent.
      duration: NOTICE_DURATION_MS,
      dismissible: true,
      className: '!w-[420px] !max-w-[calc(100vw-2rem)] !gap-2 !py-2 !pl-3 !pr-2',
      classNames: {
        content: 'min-w-0 flex-1 !gap-0.5',
        title: 'truncate !leading-5',
        description: 'truncate !leading-4',
        actionButton: '!h-7 !shrink-0 !rounded-md !px-2.5'
      },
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
