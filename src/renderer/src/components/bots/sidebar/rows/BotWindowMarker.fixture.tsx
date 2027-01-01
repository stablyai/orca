import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import WorktreeJumpPalette from '../../../worktree-jump/WorktreeJumpPalette'
import { BotRow } from './BotRow'

const now = Date.now()
const MIN = 60_000

function makeBot(id: string, name: string, fields: Partial<Bot> = {}): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: now - 30 * MIN,
    updatedAt: now - 5 * MIN,
    ...fields
  }
}

const layoutOwner = makeBot('layout-owner', 'Layout owner', { updatedAt: now - 5_000 })
const botBuilder = makeBot('bot-builder', 'Bot builder', { updatedAt: now - 3 * MIN })
const releaseBot = makeBot('release-manager', 'Release manager', { updatedAt: now - 45 * MIN })

function makeHome(bot: Bot, unread = false) {
  return makeFolderWorkspace({
    id: bot.folderWorkspaceId,
    name: bot.name,
    folderPath: `/bots/${bot.folder}`,
    isUnread: unread,
    lastActivityAt: bot.updatedAt
  })
}

const sessions: AgentStatusEntry[] = [
  {
    paneKey: chatPaneKey('chat-layout-owner'),
    worktreeId: folderWorkspaceKey(layoutOwner.folderWorkspaceId),
    agentType: 'claude',
    state: 'working',
    prompt: '',
    toolName: 'Edit',
    toolInput: 'src/renderer/src/components/bots/sidebar/rows/BotRow.tsx',
    updatedAt: now - 5_000,
    stateStartedAt: now - 5_000,
    stateHistory: []
  },
  {
    paneKey: chatPaneKey('chat-bot-builder'),
    worktreeId: folderWorkspaceKey(botBuilder.folderWorkspaceId),
    agentType: 'claude',
    state: 'waiting',
    prompt: '',
    lastAssistantMessage: 'Waiting for your answer',
    updatedAt: now - 3 * MIN,
    stateStartedAt: now - 3 * MIN,
    stateHistory: []
  },
  {
    paneKey: chatPaneKey('chat-release-manager'),
    worktreeId: folderWorkspaceKey(releaseBot.folderWorkspaceId),
    agentType: 'claude',
    state: 'done',
    prompt: '',
    lastAssistantMessage: 'The v1.4 cut is ready for a smoke pass',
    updatedAt: now - 45 * MIN,
    stateStartedAt: now - 45 * MIN,
    stateHistory: []
  }
]

const POPPED_OUT_WINDOW_KEY = 'win-bot-2'

function installPoppedOutOwnership(): void {
  const homeKey = folderWorkspaceKey(layoutOwner.folderWorkspaceId)
  const homeIdentity = workspaceIdentityOf('local', homeKey)
  setWindowOwnershipSnapshot({
    claims: [
      {
        windowKey: POPPED_OUT_WINDOW_KEY,
        windowNumber: 2,
        claims: [
          {
            kind: 'bot',
            hostId: 'local',
            homeWorkspaceKey: homeKey,
            botId: layoutOwner.id
          }
        ]
      }
    ],
    ownerByWorkspace: {
      [homeIdentity]: POPPED_OUT_WINDOW_KEY
    }
  })
}

function stubDesktopOwnershipBridge(): void {
  Reflect.set(window.api, 'ownership', {
    windowKey: 'main',
    windowKind: 'main',
    get: async () => ({ claims: [], ownerByWorkspace: {} }),
    onChanged: () => () => {},
    onMoved: () => () => {},
    onMoveFailed: () => () => {},
    onCreatedElsewhere: () => () => {},
    select: async () => ({ ok: true }),
    launchAgent: async () => ({ ok: true }),
    onLaunchAgent: () => () => {},
    replyLaunchAgentResult: () => {},
    onRelease: () => () => {},
    onReleaseAborted: () => () => {},
    replyReleased: () => {}
  })
  const results: Record<string, unknown> = {
    'bots.list': { bots: [botBuilder, layoutOwner, releaseBot], waits: {} },
    'bots.groups.list': { groups: [] },
    'bots.chatTree': { chats: [], workspaceChats: {} },
    'bots.upNext.unseen': { unseen: {} },
    'bots.roster': {
      bots: [botBuilder, layoutOwner, releaseBot].map((bot) => ({
        id: bot.id,
        name: bot.name,
        specialty: ''
      }))
    }
  }
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async ({ method }: { method: string }) =>
      method in results
        ? { ok: true, result: results[method] }
        : { ok: false, error: { code: 'runtime_unavailable', message: method } }
  })
}

const FOLD = {
  folded: true,
  total: 3,
  counts: { permission: 0, working: 3 },
  onToggle: () => {}
}

export const markerRowBeforeAfter = defineFixture({
  width: 640,
  store: {
    agentStatusByPaneKey: acceptedAgentStatuses(sessions.map((entry) => [entry.paneKey, entry]))
  },
  setup: () => {
    stubDesktopOwnershipBridge()
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBotGroups([])
    publishBots([botBuilder, layoutOwner, releaseBot], {
      threadReplies: false,
      webhooks: undefined
    })
    installPoppedOutOwnership()
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-wrap items-start gap-6 bg-background p-4">
        <div className="flex flex-col gap-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            Before (in main window)
          </div>
          <div className="flex w-[276px] flex-col gap-0.5 rounded-lg border border-border bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground">
            <BotRow
              bot={botBuilder}
              home={makeHome(botBuilder, true)}
              isActive={false}
              fold={{ ...FOLD, counts: { permission: 1, working: 0 } }}
              onOpen={() => {}}
            />
            <BotRow
              bot={layoutOwner}
              home={makeHome(layoutOwner)}
              isActive
              fold={FOLD}
              onOpen={() => {}}
            />
            <BotRow
              bot={releaseBot}
              home={makeHome(releaseBot)}
              isActive={false}
              fold={{ ...FOLD, counts: { permission: 0, working: 0 } }}
              onOpen={() => {}}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            After (popped out to Window 2)
          </div>
          <div className="flex w-[276px] flex-col gap-0.5 rounded-lg border border-border bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground">
            <BotRow
              bot={botBuilder}
              home={makeHome(botBuilder, true)}
              isActive={false}
              fold={{ ...FOLD, counts: { permission: 1, working: 0 } }}
              onOpen={() => {}}
            />
            <BotRow
              bot={layoutOwner}
              home={makeHome(layoutOwner)}
              isActive={false}
              windowMarkerKey={POPPED_OUT_WINDOW_KEY}
              fold={null}
              onOpen={() => {}}
            />
            <BotRow
              bot={releaseBot}
              home={makeHome(releaseBot)}
              isActive={false}
              fold={{ ...FOLD, counts: { permission: 0, working: 0 } }}
              onOpen={() => {}}
            />
          </div>
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
})

export const markerRowPaused = defineFixture({
  width: 300,
  setup: () => {
    stubDesktopOwnershipBridge()
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBotGroups([])
    publishBots([layoutOwner], { threadReplies: false, webhooks: undefined })
    installPoppedOutOwnership()
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex w-[276px] flex-col gap-0.5 bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground">
        {[false, true].map((paused) => (
          <BotRow
            key={String(paused)}
            bot={{ ...layoutOwner, paused }}
            home={makeHome(layoutOwner)}
            isActive={false}
            windowMarkerKey={POPPED_OUT_WINDOW_KEY}
            onOpen={() => {}}
          />
        ))}
      </div>
    </ConfirmationDialogProvider>
  )
})

function contextMenuFixture(poppedOut: boolean) {
  return defineFixture({
    width: 340,
    store: {
      agentStatusByPaneKey: acceptedAgentStatuses(sessions.map((entry) => [entry.paneKey, entry]))
    },
    setup: () => {
      stubDesktopOwnershipBridge()
      setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
      publishBotGroups([])
      publishBots([botBuilder, layoutOwner, releaseBot], {
        threadReplies: false,
        webhooks: undefined
      })
      if (poppedOut) {
        installPoppedOutOwnership()
      } else {
        setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      }
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="h-[380px] bg-background p-3">
          <div className="flex w-[276px] flex-col gap-0.5 rounded-lg border border-border bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground">
            <BotRow
              bot={botBuilder}
              home={makeHome(botBuilder, true)}
              isActive={false}
              fold={{ ...FOLD, counts: { permission: 1, working: 0 } }}
              onOpen={() => {}}
            />
            <div data-target-bot-row="">
              <BotRow
                bot={layoutOwner}
                home={makeHome(layoutOwner)}
                isActive={false}
                windowMarkerKey={poppedOut ? POPPED_OUT_WINDOW_KEY : null}
                fold={poppedOut ? null : FOLD}
                onOpen={() => {}}
              />
            </div>
            <BotRow
              bot={releaseBot}
              home={makeHome(releaseBot)}
              isActive={false}
              fold={{ ...FOLD, counts: { permission: 0, working: 0 } }}
              onOpen={() => {}}
            />
          </div>
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      const target = frame.querySelector('[data-target-bot-row] [data-worktree-card-surface]')
      if (!target) {
        return
      }
      const rect = target.getBoundingClientRect()
      target.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 90,
          clientY: rect.top + 18
        })
      )
      await new Promise((resolve) => requestAnimationFrame(resolve))
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  })
}

export const contextMenuOpenInNewWindow = contextMenuFixture(false)
export const contextMenuPoppedOut = contextMenuFixture(true)

export const cmdJPoppedOutBot = defineFixture({
  width: 760,
  store: {
    activeModal: 'worktree-palette',
    agentStatusByPaneKey: acceptedAgentStatuses(sessions.map((entry) => [entry.paneKey, entry])),
    folderWorkspaces: [botBuilder, layoutOwner, releaseBot].map((bot) => makeHome(bot))
  },
  setup: () => {
    stubDesktopOwnershipBridge()
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBotGroups([])
    publishBots([botBuilder, layoutOwner, releaseBot], {
      threadReplies: false,
      webhooks: undefined
    })
    installPoppedOutOwnership()
    useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
  },
  render: () => <WorktreeJumpPalette />
})
