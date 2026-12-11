// The Bots section's Orca Cloud group, alone and in the sidebar.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '../bots/SidebarBotsSection'
import { SidebarBotsSplit } from '../sidebar/SidebarBotsSplit'
import { SidebarContentViewport } from '../sidebar/SidebarContentViewport'
import { CloudBotsSidebarGroup } from './CloudBotsSidebarGroup'
import type { CloudBotSidebarRow } from './cloud-bots-sidebar-model'
import { installCloudBotsFixtureApi, ok, PENDING } from './cloud-bots-api-fixtures'
import { ListBotsResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { NeedsYouResponse } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { setCloudBotsAccessForFixtures } from './use-cloud-bots-access'

const A = 'cb_00000000000000000000000a'
const B = 'cb_00000000000000000000000b'
const C = 'cb_00000000000000000000000c'
const D = 'cb_00000000000000000000000d'

const ROWS: CloudBotSidebarRow[] = [
  {
    botId: A,
    name: 'Docs bot',
    avatarRef: mascotAvatar('H2'),
    status: 'enabled',
    pauseReason: null,
    needsYou: 2,
    working: false
  },
  {
    botId: B,
    name: 'Flaky test fixer',
    avatarRef: mascotAvatar('K2'),
    status: 'enabled',
    pauseReason: null,
    needsYou: 0,
    working: true
  },
  {
    botId: C,
    name: 'Release notes',
    avatarRef: null,
    status: 'paused',
    pauseReason: 'setup_required',
    needsYou: 0,
    working: false
  },
  {
    botId: D,
    name: 'Dependency bumps',
    avatarRef: mascotAvatar('O1'),
    status: 'draft',
    pauseReason: null,
    needsYou: 0,
    working: false
  },
  {
    botId: 'cb_00000000000000000000000e',
    name: 'Codex reviewer',
    avatarRef: null,
    status: 'paused',
    pauseReason: 'agent_login_needed',
    needsYou: 1,
    working: false
  }
]

const frame = (children: React.ReactNode) => (
  <div className="w-[300px] bg-worktree-sidebar p-1 text-worktree-sidebar-foreground">
    {children}
  </div>
)

export const rows = defineFixture({
  width: 300,
  render: () =>
    frame(<CloudBotsSidebarGroup sidebar={{ state: 'ready', rows: ROWS, needsYou: 2 }} />)
})

export const loading = defineFixture({
  width: 300,
  render: () => frame(<CloudBotsSidebarGroup sidebar={{ state: 'loading' }} />)
})

export const loadFailed = defineFixture({
  width: 300,
  render: () =>
    frame(
      <CloudBotsSidebarGroup
        sidebar={{
          state: 'error',
          failure: { code: 'unreachable', status: null },
          reload: () => {}
        }}
      />
    )
})

function hostBot(id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder,
    createdAt: 1,
    updatedAt: 1
  }
}

const HOST_BOTS = [hostBot('triage', 'Triage bot', 'K2', 0), hostBot('disk', 'Disk Space', 'D1', 1)]

const summary = (botId: string, name: string, patch: Record<string, unknown> = {}) => ({
  botId,
  name,
  avatarRef: null,
  state: 'enabled',
  pauseReason: null,
  activePolicyRev: 1,
  createdByUserId: 'user_1',
  createdAt: 1,
  updatedAt: 1,
  me: { capabilities: ['ask', 'inspect'] },
  ...patch
})

function installCloud(): void {
  setCloudBotsAccessForFixtures('create')
  installCloudBotsFixtureApi({
    listBots: () =>
      ok(
        ListBotsResponse.parse({
          bots: [
            summary(A, 'Docs bot', { avatarRef: mascotAvatar('H2') }),
            summary(B, 'Flaky test fixer', { avatarRef: mascotAvatar('K2') }),
            summary(C, 'Release notes', { state: 'paused', pauseReason: 'setup_required' })
          ]
        })
      ),
    needsYou: () =>
      ok(
        NeedsYouResponse.parse({
          items: [{ kind: 'question', botId: A, title: 'Which base?', createdAt: 1, actions: [] }]
        })
      ),
    listRuns: () => ok({ runs: [], nextBefore: null })
  })
}

function sidebar(hostBots: Bot[]) {
  return defineFixture({
    width: 300,
    store: {
      sidebarBotsHeight: 420,
      folderWorkspaces: hostBots.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`
        })
      )
    },
    setup: () => {
      stubBots(hostBots)
      installCloud()
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
          style={{ height: 460 }}
        >
          <SidebarContentViewport>
            <SidebarBotsSplit>
              <SidebarBotsSection onOpenBot={() => {}} />
            </SidebarBotsSplit>
          </SidebarContentViewport>
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

/** Computer bots first, then the team's cloud bots. */
export const inSidebar = sidebar(HOST_BOTS)
/** Only cloud bots: they replace the section's empty state. */
export const cloudOnly = sidebar([])

/** Still reading: the empty state waits rather than flashing. */
export const cloudLoading = defineFixture({
  width: 300,
  setup: () => {
    stubBots([])
    setCloudBotsAccessForFixtures('create')
    installCloudBotsFixtureApi({ listBots: PENDING, needsYou: PENDING, listRuns: PENDING })
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div
        className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
        style={{ height: 300 }}
      >
        <SidebarContentViewport>
          <SidebarBotsSplit>
            <SidebarBotsSection onOpenBot={() => {}} />
          </SidebarBotsSplit>
        </SidebarContentViewport>
      </div>
    </ConfirmationDialogProvider>
  )
})
