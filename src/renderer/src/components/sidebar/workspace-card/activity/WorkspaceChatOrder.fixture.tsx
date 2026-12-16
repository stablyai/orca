import type { StructuredTab } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { projectStatus } from '@/components/native-chat/session/status/structured-agent-session-status-projection'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeStructuredChatTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import SidebarWorkspaceOptionsMenu from '../../worktree-list/controls/SidebarWorkspaceOptionsMenu'
import WorktreeCardAgents from './WorktreeCardAgents'

const folders = ['Alpha', 'Beta'].map((name) =>
  makeFolderWorkspace({ id: name, name, folderPath: `/fixtures/${name}` })
)

export const projects = defineFixture({
  width: 360,
  store: { agentActivityDisplayMode: 'full', folderWorkspaces: folders },
  setup() {
    stubBots([], undefined, { results: { 'session.tabs.activate': {} } })
    const now = Date.now()
    for (const folder of folders) {
      const worktreeId = folderWorkspaceKey(folder.id)
      const tabs = ['First', 'Second', 'Third', 'Empty'].map((title, i): StructuredTab => ({
        ...makeStructuredChatTab({
          id: folder.id + i,
          entityId: folder.id + i,
          worktreeId,
          executionHostId: 'local',
          label: title,
          customLabel: title,
          sortOrder: i,
          createdAt: now + i
        }),
        contentType: 'agent-session'
      }))
      const group = makeTabGroup({
        id: 'g',
        worktreeId,
        tabOrder: tabs.map((tab) => tab.id),
        activeTabId: tabs[0]!.id
      })
      useAppStore.setState((state) => ({
        unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, [worktreeId]: tabs },
        groupsByWorktree: { ...state.groupsByWorktree, [worktreeId]: [group] },
        activeGroupIdByWorktree: { ...state.activeGroupIdByWorktree, [worktreeId]: group.id }
      }))
      useAppStore.getState().transactAgentStatuses((tx) => {
        tabs.forEach((tab, i) =>
          projectStatus(
            tx,
            tab,
            {
              sessionId: tab.entityId,
              workspaceId: worktreeId,
              agent: 'codex',
              status: i === 3 ? null : 'idle',
              latestPrompt: i === 3 ? '' : tab.label,
              latestMessageAt: i === 3 ? undefined : now - (i === 0 ? 60000 : 30000),
              updatedAt: now + i
            },
            'live',
            null
          )
        )
      })
    }
  },
  render: () => (
    <div className="bg-sidebar p-3 text-sidebar-foreground">
      <SidebarWorkspaceOptionsMenu />
      {folders.map((folder) => (
        <section key={folder.id} aria-label={folder.name} draggable>
          <h2>{folder.name}</h2>
          <WorktreeCardAgents worktreeId={folderWorkspaceKey(folder.id)} />
        </section>
      ))}
    </div>
  )
})
