import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'

/** Shown only when a row click needs the plugin that organization settings kept out of this launch. */
export function showClaudePluginRefusedNotice(): void {
  if (useAppStore.getState().settings?.claudePluginRefusedNoticeOff) {
    return
  }
  toast.info(
    translate(
      'auto.lib.claudeAgentRowView.pluginRefused',
      'Subagent navigation is off in this terminal. Your organization’s Claude settings block the Orca plugin it needs.'
    ),
    {
      id: 'claude-plugin-refused',
      classNames: TRAILING_ACTIONS_CLASS_NAMES,
      cancel: {
        label: translate('auto.lib.claudeAgentRowView.pluginRefusedDontShow', "Don't show again"),
        onClick: () => {
          void useAppStore.getState().updateSettings({ claudePluginRefusedNoticeOff: true })
        }
      }
    }
  )
}
