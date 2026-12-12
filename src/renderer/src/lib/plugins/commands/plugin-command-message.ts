import { toast } from 'sonner'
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

/** Runs a plugin command bound to a keybinding on the active workspace and shows its `{ message }`. */
export async function executePluginKeybindingCommand(
  command: ActivePluginCommand,
  activeWorktreeId: string | null
): Promise<void> {
  showPluginCommandMessage(
    await executePluginCommand(command, 'plugin-keybinding', { worktreeId: activeWorktreeId })
  )
}
