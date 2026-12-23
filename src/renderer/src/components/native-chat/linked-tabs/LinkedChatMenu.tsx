import {
  chatProviderAgents,
  useHostStructuredAgentsVersion
} from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import {
  ownWorkspaceValues,
  isOwnWorkspaceKey
} from '@/lib/workspace/ownership/own-workspace-entries'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  shareIdOfSharedHostId,
  unscopeSharedFolderWorkspaceKey
} from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'

import { Monitor } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuLabel
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import type { ChatTabTarget } from '@/lib/agent-session/linked-chat-reference'
import {
  linkedChatOwner,
  openLinkedChat,
  startLinkedChat,
  unavailable,
  targetFor
} from './open-linked-chat'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

function WorkspaceItems({
  target,
  owner,
  source,
  tabs
}: {
  target: ChatTabTarget
  owner: ExecutionHostId
  source: string
  tabs: Tab[]
}) {
  const t = useTranslate()
  const names = useStructuredChatTabNames()
  useHostStructuredAgentsVersion()
  const agents = chatProviderAgents(owner, readRuntimeStatuses())
  const workspace = useWorktreeById(source, owner)
  return (
    <>
      <DropdownMenuLabel>
        {workspace?.displayName || workspace?.branch || source.split('::').pop()}
      </DropdownMenuLabel>
      {agents.map((agent) => (
        <DropdownMenuItem
          key={agent}
          onSelect={() => void startLinkedChat(target, source, owner, agent).catch(unavailable)}
        >
          {t('linkedChat.newChat', 'New {{agent}} chat', { agent: getAgentLabel(agent) })}
        </DropdownMenuItem>
      ))}
      {tabs.map((tab) => (
        <DropdownMenuItem key={tab.id} onSelect={() => openLinkedChat(target, tab, owner)}>
          <span className="truncate">
            {projectedStructuredChatTabName(tab, names) ||
              tab.generatedLabel ||
              `${tab.agentSessionAgent} · ${tab.entityId.slice(-6)}`}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  )
}
function HostItem({
  target,
  owner,
  items
}: {
  target: ChatTabTarget
  owner: ExecutionHostId
  items: Map<string, Tab[]>
}) {
  const t = useTranslate()
  const [name] = useState(() =>
    selectExecutionHostDisplayLabel(useAppStore.getState(), owner, { t })
  )
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Monitor />
        {name}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable className="w-72">
        {Array.from(items, ([source, tabs]) => (
          <WorkspaceItems key={source} {...{ source, tabs, target, owner }} />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
export function LinkedChatMenu({ worktreeId, groupId }: { worktreeId: string; groupId: string }) {
  const t = useTranslate()
  // Take one inventory snapshot when the + menu mounts. Selection rechecks ownership.
  const [target] = useState(() => targetFor(worktreeId, groupId))
  const [hosts] = useState(() => target && listChatHosts(target))

  if (!target || !hosts?.size) {
    return null
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Monitor />
        {t('linkedChat.pickHost', 'Chat by host')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {Array.from(hosts, ([owner, items]) => (
          <HostItem key={owner} {...{ owner, items, target }} />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

function listChatHosts({ worktreeId, hostId }: ChatTabTarget) {
  const state = useAppStore.getState()
  const hosts = new Map<ExecutionHostId, Map<string, Tab[]>>()
  for (const tabs of ownWorkspaceValues(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.worktreeId === worktreeId && tab.executionHostId === hostId) {
        continue
      }
      const owner = linkedChatOwner(tab)
      if (!owner) {
        continue
      }
      const items = hosts.get(owner) ?? new Map<string, Tab[]>()
      const list = items.get(tab.worktreeId) ?? []
      list.push(tab)
      items.set(tab.worktreeId, list)
      hosts.set(owner, items)
    }
  }
  // A paired workspace can start its first chat from the host's advertised agents.
  const statuses = readRuntimeStatuses()
  for (const rows of Object.values(selectWorktreesByRepo(state))) {
    for (const workspace of rows) {
      if (
        !isOwnWorkspaceKey(workspace.id) ||
        (workspace.id === worktreeId && (workspace.hostId ?? 'local') === hostId) ||
        unscopeSharedFolderWorkspaceKey(workspace.id) !== workspace.id
      ) {
        continue
      }
      const owner = workspace.hostId ?? getKnownExecutionHostIdForWorktree(state, workspace.id)
      if (
        !owner ||
        owner === 'local' ||
        shareIdOfSharedHostId(owner) ||
        !structuredAgentSessionTargetForHost(owner) ||
        !readHostStructuredAgents(owner, statuses)?.some((item) => isTuiAgent(item.agent))
      ) {
        continue
      }
      const items = hosts.get(owner) ?? new Map<string, Tab[]>()
      if (!items.has(workspace.id)) {
        items.set(workspace.id, [])
      }
      hosts.set(owner, items)
    }
  }
  return hosts
}
