import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'

/** Shown only when a row click needs the plugin this launch left out; `policy` when the session's own
 *  config folder is known to refuse it. */
export function showClaudePluginRefusedNotice(policy: boolean): void {
  if (useAppStore.getState().settings?.claudePluginRefusedNoticeOff) {
    return
  }
  toast.info(
    policy
      ? translate(
          'auto.lib.claudeAgentRowView.pluginRefused',
          'Subagent navigation is off in this terminal. Your organization’s Claude settings block the Orca plugin it needs.'
        )
      : translate(
          'auto.lib.claudeAgentRowView.pluginOmitted',
          'Subagent navigation is off in this terminal. It opened under a Claude account whose organization settings block the Orca plugin. Open a new terminal to use it.'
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
