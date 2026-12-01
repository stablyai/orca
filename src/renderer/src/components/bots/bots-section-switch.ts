import { toast } from 'sonner'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

/** Hides the first-bot card for good; the section header and its + stay. */
export function hideBotsOnboardingCard(): Promise<void> {
  return useAppStore.getState().updateSettings({ botsOnboardingCardHidden: true })
}

/** Settings › Bots, where the bots switch lives. */
export function openBotsSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({ pane: 'bots', repoId: null })
  openSettingsPage()
}

/** Writes the Settings › Bots switch off, asking first only when there are bots to hide. */
export async function turnOffBots(
  confirm: ConfirmationDialogContextValue,
  hasBots: boolean
): Promise<boolean> {
  if (
    hasBots &&
    !(await confirm({
      title: translate('bots.sectionMenu.confirmTitle', 'Turn off bots?'),
      description: translate(
        'bots.sectionMenu.confirmDescription',
        'Your bots will be hidden from the sidebar, and bots on this computer will stop taking messages and running automations. Their folders, memory and chats stay where they are.'
      ),
      confirmLabel: translate('bots.sectionMenu.turnOff', 'Turn off bots')
    }))
  ) {
    return false
  }
  await useAppStore.getState().updateSettings({ botsEnabled: false })
  // updateSettings only logs a failed write; the store changes only once it lands.
  if (useAppStore.getState().settings?.botsEnabled !== false) {
    return false
  }
  toast(translate('bots.sectionMenu.turnedOff', 'Bots turned off'), {
    classNames: INLINE_ACTION_CLASS_NAMES,
    description: translate(
      'bots.sectionMenu.turnedOffDescription',
      'Turn back on in Settings › Bots.'
    ),
    action: {
      label: translate('bots.sectionMenu.undo', 'Undo'),
      onClick: () => void useAppStore.getState().updateSettings({ botsEnabled: true })
    }
  })
  return true
}
