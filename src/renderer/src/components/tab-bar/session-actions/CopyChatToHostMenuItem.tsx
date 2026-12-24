import { useState } from 'react'
import { MonitorUp } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { useAppStore } from '@/store/index'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { useTranslate } from '@/i18n/use-translate'
import { listCopyChatHosts } from '@/lib/agent-session/copy-to-host/copy-chat-to-host'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isConversationTransferAgent } from '#shared/ai-vault/contracts/ai-vault-conversation-transfer'
import type { NativeChatTabSession } from './tab-session-history-switch'

export function CopyChatToHostMenuItem({
  worktreeId,
  nativeChat,
  menuKind = 'context'
}: {
  worktreeId: string
  nativeChat: NativeChatTabSession
  menuKind?: 'context' | 'dropdown'
}): React.JSX.Element | null {
  const t = useTranslate()
  const { sessionId, agent } = nativeChat
  // Read once per menu open, like the other session actions.
  const [offer] = useState(() => {
    if (!isConversationTransferAgent(agent)) {
      return null
    }
    const state = useAppStore.getState()
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
      (candidate) => candidate.entityId === sessionId
    )
    const sourceHostId = structuredAgentSessionOwnerForTab(state, tab ?? { worktreeId })
    if (!sourceHostId) {
      return null
    }
    const listed = listCopyChatHosts(state, sourceHostId, agent)
    // The host refuses a copy mid-turn too; this only says so before the dialog.
    const status = state.agentStatusByPaneKey.get(chatPaneKey(sessionId))?.state
    const busy = status !== undefined && status !== 'done'
    return listed.hosts.length > 0 ? { ...listed, sourceHostId, agent, busy } : null
  })
  const rows = useBoundedHostRows(offer?.hosts ?? [])
  if (!offer) {
    return null
  }
  const context = menuKind === 'context'
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Sub = context ? ContextMenuSub : DropdownMenuSub
  const SubTrigger = context ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const SubContent = context ? ContextMenuSubContent : DropdownMenuSubContent
  const label = t('components.tab.bar.copyChatToHost.menu', 'Copy to host')
  const reasons = {
    offline: t('components.tab.bar.copyChatToHost.offline', 'Not connected'),
    outdated: t('components.tab.bar.copyChatToHost.outdated', 'Update Orca on this host'),
    busy: t('components.tab.bar.copyChatToHost.busy', 'Wait for the turn to finish')
  }
  const blocked = offer.sourceOutdated ? reasons.outdated : offer.busy ? reasons.busy : null
  if (blocked) {
    return (
      <Item disabled>
        <MonitorUp className="size-3.5" />
        {label}
        <span className="ml-auto pl-3 text-muted-foreground">{blocked}</span>
      </Item>
    )
  }
  return (
    <Sub>
      <SubTrigger>
        <MonitorUp className="size-3.5" />
        {label}
      </SubTrigger>
      <SubContent>
        {rows.searchable ? (
          <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
        ) : null}
        {rows.shown.map((host) => (
          <Item
            key={host.id}
            disabled={host.problem !== null}
            onSelect={() =>
              useAppStore.getState().openModal('copy-chat-to-host', {
                sessionId,
                agent: offer.agent,
                worktreeId,
                sourceHostId: offer.sourceHostId,
                targetHostId: host.id
              })
            }
          >
            {host.label}
            {host.problem ? (
              <span className="ml-auto pl-3 text-muted-foreground">{reasons[host.problem]}</span>
            ) : null}
          </Item>
        ))}
        <HostListOverflowNote hiddenCount={rows.hiddenCount} />
      </SubContent>
    </Sub>
  )
}
