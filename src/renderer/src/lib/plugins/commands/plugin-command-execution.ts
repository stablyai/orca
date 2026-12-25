import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import {
  collectActivePluginCommands,
  usePluginPanelsStore,
  type ActivePluginCommand
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { ClaimedPluginCommand } from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'
import { isWorkspaceScopedPluginContext } from '../../../../../shared/plugins/contributions/plugin-command-contribution'
import { dispatchAppCommand, type AppCommandSource } from '../../app-commands/app-command-dispatch'

type RunnablePluginCommand = Pick<ActivePluginCommand, 'pluginKey' | 'id' | 'handler'>

/** Resolves with whatever a worker handler returned; built-in actions return nothing. */
export async function executePluginCommand(
  command: RunnablePluginCommand,
  source: AppCommandSource
): Promise<unknown> {
  if (command.handler.type === 'built-in') {
    if (!dispatchAppCommand(command.handler.action, source)) {
      throw new Error('built-in action is unavailable in the current context')
    }
    return undefined
  }
  return window.api.plugins.invokeCommand({
    pluginKey: command.pluginKey,
    commandId: command.id
  })
}

/** Runs a plugin command its keybinding matched; a failure shows a toast. */
export function runPluginCommandFromKeybinding(command: RunnablePluginCommand): void {
  void executePluginCommand(command, 'plugin-keybinding').catch(() => {
    toast.error(translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
  })
}

/**
 * Runs a command whose key main claimed while this window's plugin list lacks it (still loading,
 * failed or stale), when replaying the key would find nothing to run. False: replay the key.
 */
export function runClaimedPluginCommandMissingHere(command: ClaimedPluginCommand): boolean {
  if (isWorkspaceScopedPluginContext(command.context) && !useAppStore.getState().activeWorktreeId) {
    return false
  }
  const listed = collectActivePluginCommands(usePluginPanelsStore.getState().plugins).some(
    ({ pluginKey, id }) => pluginKey === command.pluginKey && id === command.id
  )
  if (listed) {
    return false
  }
  runPluginCommandFromKeybinding(command)
  return true
}
