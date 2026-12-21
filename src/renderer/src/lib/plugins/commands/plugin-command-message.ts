import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { executePluginCommand } from './plugin-command-execution'
import { pluginCommandResultMessageSchema } from '../../../../../shared/plugins/contributions/plugin-workspace-command-args'

/** Shows a worker command's `{ message }` answer as a toast. */
export function showPluginCommandMessage(result: unknown): void {
  const reply = pluginCommandResultMessageSchema.safeParse(result)
  if (reply.success) {
    // Why untranslated: the plugin wrote it, like its manifest titles.
    toast(reply.data.message)
  }
}

/** Runs a plugin command its keybinding matched on the active workspace, shows its `{ message }`
 *  answer, and shows a toast when it fails. */
export function runPluginKeybindingCommand(
  command: ActivePluginCommand,
  activeWorktreeId: string | null
): void {
  void executePluginCommand(command, 'plugin-keybinding', { worktreeId: activeWorktreeId })
    .then(showPluginCommandMessage)
    .catch(() => {
      toast.error(translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
    })
}
