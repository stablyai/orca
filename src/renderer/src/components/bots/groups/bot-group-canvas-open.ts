import { callBotRpc, botTarget } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupCanvas } from '../../../../../shared/bots/groups/bot-group-room-marks'
import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** Opens the room's canvas as an editor tab beside it, starting one when there is none. */
export async function openBotGroupCanvas(
  group: BotGroup,
  threadId: string | undefined
): Promise<void> {
  const { path } = await callBotRpc<BotGroupCanvas>(group, 'bots.groups.canvas', {
    groupId: group.id,
    threadId,
    create: true
  })
  const environmentId = runtimeTargetEnvironmentId(botTarget(group))
  useAppStore.getState().openFile(
    {
      filePath: path,
      relativePath: getRuntimePathBasename(path),
      worktreeId: folderWorkspaceKey(group.folderWorkspaceId),
      runtimeEnvironmentId: environmentId ?? undefined,
      language: 'markdown',
      mode: 'edit'
    },
    { focusEditor: true, suppressActiveRuntimeFallback: environmentId === null }
  )
}
