import type { PluginSessionHistoryInvocation } from '../../../shared/plugins/commands/plugin-session-history'
import { isPluginJsonObject } from '../../../shared/plugins/manifest/plugin-json-object'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginWorkerController } from '../workers/plugin-worker-controller'
import { runPluginReplacementWithinDeadline } from './plugin-command-replacement-deadline'
import { pluginSessionHistoryRevision } from './plugin-session-history-revision'

async function captureHistorySelection(chatId: string | undefined) {
  const { aiVaultSessionListCacheGeneration } =
    await import('../../ai-vault/listing/cached-session-list')
  // CLI deletions invalidate the list. Native chats also have per-chat tombstones.
  const generation = aiVaultSessionListCacheGeneration()
  const records = chatId
    ? await import('../../runtime/agent-session/records/agent-session-record-store-slot')
    : undefined
  return () => {
    if (
      generation !== aiVaultSessionListCacheGeneration() ||
      (chatId && records?.peekOpenedAgentSessionRecordStore()?.deletedChats.hasSession(chatId))
    ) {
      throw new Error('The selected session is no longer current')
    }
  }
}

export function assertPluginWorkerCommand(
  plugin: ValidDiscoveredPlugin,
  commandId: string,
  sessionHistory?: PluginSessionHistoryInvocation
): ValidDiscoveredPlugin['manifest']['contributes']['commands'][number] {
  const command = plugin.manifest.contributes.commands.find((entry) => entry.id === commandId)
  if (!command) {
    throw new Error(`plugin ${plugin.pluginKey} does not contribute command ${commandId}`)
  }
  // Renderer-owned action aliases cannot activate workers, even through direct IPC.
  if (command.action !== undefined) {
    throw new Error(`plugin ${plugin.pluginKey} command ${commandId} is a built-in action alias`)
  }
  if (
    sessionHistory &&
    (!command.sessionHistory ||
      !sessionHistory.revision ||
      pluginSessionHistoryRevision(plugin) !== sessionHistory.revision ||
      !plugin.manifest.capabilities.some(({ kind }) => kind === 'history:selection'))
  ) {
    throw new Error(`plugin ${plugin.pluginKey} command ${commandId} cannot receive this selection`)
  }
  return command
}

export function createPluginCommandInvoker(
  findApproved: (pluginKey: string) => ValidDiscoveredPlugin | null,
  workers: Pick<PluginWorkerController, 'ensure'>
) {
  return async function invokeCommand(
    pluginKey: string,
    commandId: string,
    args?: unknown,
    /** Epoch ms past which the caller stopped waiting, so a slow start must not run it late. */
    startBy?: number,
    sessionHistory?: PluginSessionHistoryInvocation
  ): Promise<unknown> {
    const assertCurrent =
      sessionHistory && (await captureHistorySelection(sessionHistory.session.chatId))
    const plugin = findApproved(pluginKey)
    if (!plugin) {
      throw new Error(`plugin ${pluginKey} is not enabled`)
    }
    const command = assertPluginWorkerCommand(plugin, commandId, sessionHistory)
    // An ordinary invocation (including host-admin RPC) cannot impersonate a menu click.
    if (command.sessionHistory && isPluginJsonObject(args) && 'sessionHistory' in args) {
      throw new Error('sessionHistory is reserved for the Session History menu')
    }
    assertCurrent?.()
    const handle = await workers.ensure(plugin)
    if (!handle.commands.includes(commandId)) {
      throw new Error(`plugin ${pluginKey} registered no handler for ${commandId}`)
    }
    if (sessionHistory) {
      // Activation may outlive the approval under which the menu was opened.
      const current = findApproved(pluginKey)
      if (!current) {
        throw new Error(`plugin ${pluginKey} changed or was disabled during activation`)
      }
      assertPluginWorkerCommand(current, commandId, sessionHistory)
      assertCurrent?.()
      return handle.invokeCommand(commandId, { sessionHistory: sessionHistory.session })
    }
    if (startBy !== undefined && Date.now() > startBy) {
      throw new Error(`plugin ${pluginKey} started too late to run ${commandId}`)
    }
    if (startBy !== undefined && command.replaces !== undefined) {
      // Why: past startBy the renderer runs Orca's own action, so a handler that finishes later
      // must not run it again through commands.run.
      return runPluginReplacementWithinDeadline(pluginKey, command.replaces, startBy, () =>
        handle.invokeCommand(commandId, args)
      )
    }
    return handle.invokeCommand(commandId, args)
  }
}
