import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import type { Bot } from '../../../../shared/bot-types'
import type { SharedBotHostView } from '../../../../shared/bots/shared-with-me/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import TabBar from './TabBar'

// An agent home's + menu, opened: the owner's, and a teammate's on the agent shared with them.
const SHARED: SharedBotHostView = {
  environmentId: 'shared-ivy',
  shareId: 'share-ivy',
  botId: 'ivy',
  botName: 'Ivy',
  ownerName: 'Jinwoo Hong',
  link: 'live',
  holds: true,
  held: []
}
const SHARED_HOST = toRuntimeExecutionHostId(SHARED.environmentId)
const GROUP_ID = 'bot-home-group'
const AGENTS = ['claude', 'codex'] as const
const noop = (): void => {}

function makeBot(hostId: ExecutionHostId): Bot {
  return stampBotHost(hostId, {
    id: 'ivy',
    name: 'Ivy',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'ivy',
    folderWorkspaceId: 'fw-ivy',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-ivy',
    createdAt: 1,
    updatedAt: 1
  })
}

function menuCase(hostId: ExecutionHostId, showNewHomeChatEntry = false) {
  const bot = makeBot(hostId)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  return defineFixture({
    width: 420,
    store: {
      settings: createGlobalSettingsFixture({ showNewHomeChatEntry }),
      activeWorktreeId: worktreeId,
      activeGroupIdByWorktree: { [worktreeId]: GROUP_ID },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: bot.folderWorkspaceId,
          projectGroupId: 'bots',
          name: bot.name,
          folderPath: '/home/me/.orca/bots/ivy',
          executionHostId: hostId
        })
      ],
      detectedAgentIds: [...AGENTS],
      localDetectedAgentIdsByContext: {
        host: [...AGENTS],
        'host\u0000all-agents': [...AGENTS]
      },
      ensureDetectedAgents: async () => [...AGENTS]
    },
    setup: () => {
      // This computer runs agent chats, as the app's own host does.
      setLocalRuntimeCapabilitiesForTests([STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])
      const pending = () => new Promise<never>(() => {})
      Reflect.set(window.api, 'sharedBotHosts', {
        list: () => Promise.resolve({ hosts: [SHARED], sharing: true }),
        onChanged: () => () => {},
        call: pending
      })
      Reflect.set(window.api, 'runtime', { ...window.api.runtime, call: pending })
      // The shared host answers as a current one, with the owner's two agents for new chats.
      const results: Record<string, unknown> = {
        'status.get': createCompatibleRuntimeStatusResponse(SHARED.environmentId).result,
        'bots.agentChoices': { newChatAgents: AGENTS.map((agent) => ({ agent })) },
        'bots.list': { bots: [bot] },
        'bots.groups.list': { groups: [] },
        'bots.upNext.unseen': { unseen: {} },
        'bots.chatTree': { chats: [], workspaceChats: {} }
      }
      Reflect.set(window.api, 'runtimeEnvironments', {
        ...window.api.runtimeEnvironments,
        call: ({ method }: { method: string }) =>
          method in results ? Promise.resolve({ ok: true, result: results[method] }) : pending()
      })
      installSharedBotHostCatalog()
      setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
      publishBots([bot], { threadReplies: false, webhooks: undefined }, hostId)
    },
    render: () => (
      <ConfirmationDialogProvider>
        <DndContext>
          <div className="@container/tab-strip h-[420px] bg-card">
            <div className="h-8">
              <TabBar
                tabs={[]}
                activeTabId={null}
                activeTabType="terminal"
                worktreeId={worktreeId}
                groupId={GROUP_ID}
                groupActiveTabId={null}
                expandedPaneByTabId={{}}
                showAgentLaunchItems
                onActivate={noop}
                onClose={noop}
                onCloseOthers={noop}
                onCloseToRight={noop}
                onCloseToLeft={noop}
                onNewTerminalTab={noop}
                onNewBrowserTab={noop}
                onNewFileTab={noop}
                onOpenFileTab={noop}
                onOpenEntry={async () => {}}
                onSetCustomTitle={noop}
                onSetTabColor={noop}
                onTogglePaneExpand={noop}
              />
            </div>
          </div>
        </DndContext>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      const trigger = frame.querySelector<HTMLButtonElement>(
        '[data-contextual-tour-target="tab-create-menu"]'
      )
      trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      trigger?.click()
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  })
}

export const owner = menuCase(LOCAL_EXECUTION_HOST_ID)
export const teammate = menuCase(SHARED_HOST)
export const ownerWithHomeReset = menuCase(LOCAL_EXECUTION_HOST_ID, true)
