import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

export function shouldEqualizeTerminalSplits(): boolean {
  return useAppStore.getState().settings?.terminalEqualizeSplits !== false
}

export function notifyEqualizedTerminalSplit(): void {
  const { settings } = useAppStore.getState()
  if (!settings?.terminalEqualizeSplitsNoticePending || settings.terminalEqualizeSplits === false) {
    return
  }
  void appStoreActions.updateSettings({ terminalEqualizeSplitsNoticePending: false })
  toast(
    translate(
      'components.settings.TerminalInteraction.equalizeSplitsNotice',
      'Terminal splits now share space equally.'
    ),
    {
      id: 'terminal-equalize-splits',
      duration: 10000,
      action: {
        label: translate('components.settings.TerminalInteraction.turnOff', 'Turn off'),
        onClick: () => {
          void appStoreActions
            .updateSettingsOrThrow({ terminalEqualizeSplits: false })
            .catch(() => {
              toast.error(
                translate(
                  'components.settings.TerminalInteraction.equalizeSplitsFailed',
                  'Could not turn off equal terminal splits.'
                )
              )
            })
        }
      }
    }
  )
}
