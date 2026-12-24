import { Puzzle } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  fromPlugin,
  installedPluginDisplayNames,
  isLivePlugin,
  usePluginListDerived
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { isAntigravityReferenceSession } from '../../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  pluginHistoryMenuAction,
  pluginHistorySelectionSchema
} from '../../../../../../shared/plugins/commands/plugin-session-history'
import type { PluginHostListEntry } from '../../../../../../shared/plugins/plugin-list-entry'
import { pluginHistoryChatId } from '../../../../../../shared/plugins/workers/plugin-history-chat-id'
import { pluginHistorySessionId } from '../../../../../../shared/plugins/workers/plugin-history-session-id'
import { pluginHistoryWorkspaceIdSchema } from '../../../../../../shared/plugins/workers/plugin-session-reference'
import { pluginWorkspaceId } from '../../../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import type { Worktree } from '../../../../../../shared/worktree/types'

function historyCommands(plugins: readonly PluginHostListEntry[]) {
  const commands = plugins.flatMap((plugin) => {
    const revision = plugin.sessionHistoryRevision
    if (!isLivePlugin(plugin) || !revision || plugin.needsReconsent) {
      return []
    }
    return plugin.commands
      .filter((command) => command.sessionHistory && command.handler.type === 'worker')
      .map((command) => ({
        ...fromPlugin(plugin, command, installedPluginDisplayNames(plugins)),
        key: `${plugin.pluginKey}/${command.id}`,
        revision
      }))
  })
  return new Map(commands.map((command) => [command.key, command]))
}

function localWorkspaceId(worktree: Worktree | null, owner?: string): string | null {
  if (
    !worktree ||
    worktree.isArchived ||
    worktree.runtimeOwnerEnvironmentId ||
    (owner && owner !== worktree.id) ||
    (worktree.hostId && worktree.hostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    return null
  }
  const id = pluginWorkspaceId({ id: worktree.id, identityKey: worktree.identity?.key })
  return pluginHistoryWorkspaceIdSchema.safeParse(id).data ?? null
}

type RowProps = {
  menuKind: 'context' | 'dropdown'
  session: AiVaultSession
  workspaceId?: string | null
}

export function SessionHistoryPluginActions(props: RowProps) {
  const { session } = props
  if (
    isWebClientLocation() ||
    !window.api?.plugins ||
    session.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    !session.filePath ||
    session.subagent ||
    isBotGroupMemberSession(session.structuredSession?.sessionId) ||
    isAntigravityReferenceSession(session)
  ) {
    return null
  }
  return <HistoryCommands {...props} />
}

function HistoryCommands({ menuKind, session, workspaceId }: RowProps) {
  const t = useTranslate()
  const current = usePluginListDerived(historyCommands)
  const worktree = useWorktreeById(workspaceId ?? null, LOCAL_EXECUTION_HOST_ID)
  const chatId = pluginHistoryChatId(session)
  const selection = pluginHistorySelectionSchema.safeParse({
    hostId: session.executionHostId,
    agent: session.agent,
    sessionId: pluginHistorySessionId(session),
    ...(chatId ? { chatId } : {}),
    workspaceId:
      session.structuredSession && !chatId
        ? null
        : localWorkspaceId(worktree, session.structuredSession?.workspaceId)
  }).data
  // A refresh while the menu is open must never retarget the click.
  const [opened, setOpened] = useState(() => ({
    id: session.id,
    historyToken: session.historyToken,
    selection,
    commands: [...current.values()]
  }))
  // The catalog can finish loading after this menu opens. Pin its first eligible commands.
  if (opened.commands.length === 0 && current.size > 0) {
    setOpened({ ...opened, commands: [...current.values()] })
  }
  const { historyToken } = opened
  if (
    !current.size ||
    !selection ||
    historyToken === undefined ||
    session.historyToken !== historyToken ||
    session.id !== opened.id ||
    selection.agent !== opened.selection?.agent ||
    selection.sessionId !== opened.selection.sessionId ||
    selection.workspaceId !== opened.selection.workspaceId ||
    selection.chatId !== opened.selection.chatId
  ) {
    return null
  }

  const commands = opened.commands.filter(
    ({ key, revision }) => current.get(key)?.revision === revision
  )
  if (!commands.length) {
    return null
  }
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = menuKind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  const Sub = menuKind === 'context' ? ContextMenuSub : DropdownMenuSub
  const SubContent = menuKind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const Trigger = menuKind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const items = commands.map(({ key, pluginKey, id, title, pluginName, revision }) => {
    const sessionHistory = {
      revision,
      historyToken,
      sourcePath: session.filePath,
      session: selection
    }
    return (
      <Item
        key={key}
        data-plugin-history-action={pluginHistoryMenuAction(pluginKey, id, sessionHistory)}
        onSelect={() => {
          void window.api.plugins
            .invokeCommand({ pluginKey, commandId: id, sessionHistory })
            .catch(() => {
              toast.error(t('auto.App.pluginCommandFailed', 'Could not run the plugin command.'))
            })
        }}
      >
        <Puzzle className="size-3.5" />
        <span className="max-w-48 truncate">{title}</span>
        <span className="ml-auto max-w-36 truncate pl-3 text-xs text-muted-foreground">
          {pluginName}
        </span>
      </Item>
    )
  })
  return (
    <>
      <Separator />
      {items.length === 1 ? (
        items
      ) : (
        <Sub>
          <Trigger>
            <Puzzle className="size-3.5" />
            {t('auto.components.pluginCatalog.PluginCatalogLayout.title', 'Plugins')}
          </Trigger>
          <SubContent scrollable>{items}</SubContent>
        </Sub>
      )}
    </>
  )
}
