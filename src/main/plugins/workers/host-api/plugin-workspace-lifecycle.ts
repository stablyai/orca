import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { PLUGIN_HOST_ID_MAX_LENGTH } from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'

export type PluginWorkspaceSleep = 'awake' | 'sleeping' | 'unknown'
type BotRef = {
  id: string
  paused: boolean
  folderWorkspaceId: string
  chatSessionId: string | null
}
type Lifecycle = {
  sleep: PluginWorkspaceSleep
  bot: { id: string; paused: boolean; homeSessionId: string | null } | null
}
export type PluginLifecycleReader = (hostId: string | null, workspaceId: string) => Lifecycle

/** Snapshot once per explicit list, never infer Bot or sleep from an agent's activity. */
export function pluginWorkspaceLifecycle(
  bots: readonly BotRef[],
  localSleep: (workspaceId: string) => PluginWorkspaceSleep
): PluginLifecycleReader {
  const homes = new Map<string, Lifecycle['bot']>()
  for (const bot of bots) {
    const key = folderWorkspaceKey(bot.folderWorkspaceId)
    homes.set(
      key,
      homes.has(key) || !bot.id || bot.id.length > PLUGIN_HOST_ID_MAX_LENGTH
        ? null
        : {
            id: bot.id,
            paused: bot.paused,
            homeSessionId:
              bot.chatSessionId && bot.chatSessionId.length <= PLUGIN_HOST_ID_MAX_LENGTH
                ? bot.chatSessionId
                : null
          }
    )
  }
  return (hostId, id) =>
    hostId !== 'local'
      ? { sleep: 'unknown', bot: null }
      : { sleep: localSleep(id), bot: homes.get(id) ?? null }
}
