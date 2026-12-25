import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { readHostBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { sharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { rememberSharedBotOpen } from '@/lib/shared-bot-pending-open'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import { mascotAvatar, type BotMascotId } from '../../../../../shared/bot-avatar'
import type {
  SharedBotHostsState,
  SharedBotHostView,
  SharedBotRequestView
} from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '../sidebar/SidebarBotsSection'
import { SharedBotPendingPage } from './SharedBotPendingPage'
import { BotChatsTab } from '../chats/BotChatsPanel'

function ownBot(id: string, name: string, mascot: BotMascotId, createdAt: number): Bot {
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
    createdAt,
    updatedAt: createdAt
  }
}

const OWN = [ownBot('docs', 'Docs bot', 'D1', 2_000), ownBot('triage', 'Triage bot', 'K2', 1_000)]

const REQUEST: SharedBotRequestView = {
  shareId: 'share-release',
  botId: 'release',
  botName: 'Release helper',
  ownerName: 'Jinwoo Hong',
  agentCard: { mascot: 'H1', color: '#f4c4cf', outfit: 'tie' }
}

// What main publishes once the cloud took Accept: the invite gone, the agent listed, connecting.
const ACCEPTED: SharedBotHostView = {
  environmentId: 'release-env',
  shareId: REQUEST.shareId,
  botId: REQUEST.botId,
  botName: REQUEST.botName,
  ownerName: REQUEST.ownerName,
  agentCard: REQUEST.agentCard,
  link: 'unpaired',
  accepting: true,
  placedAt: 10_000,
  holds: false,
  held: []
}

function publishShares(state: SharedBotHostsState): void {
  Reflect.set(window.api, 'sharedBotHosts', {
    list: async () => state,
    onChanged: (listener: (next: SharedBotHostsState) => void) => {
      listener(state)
      return () => {}
    }
  })
  installSharedBotHostCatalog()
}

/** The Bots list, as main publishes `state`; `placeholder` off draws it as before this change. */
function listed(state: SharedBotHostsState, { placeholder = true } = {}): void {
  stubBots(OWN)
  publishShares(state)
  setBotHostListing({
    hosts: [
      { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
      ...state.hosts.map((view) => ({
        hostId: toRuntimeExecutionHostId(view.environmentId),
        state: view.hostFull
          ? ('full' as const)
          : view.accepting
            ? ('connecting' as const)
            : ('offline' as const),
        ...(placeholder ? { placeholder: sharedBotPlaceholder(view) } : {})
      }))
    ],
    updateNeeded: []
  })
}

const STORE = {
  folderWorkspaces: OWN.map((owner) =>
    makeFolderWorkspace({
      id: owner.folderWorkspaceId,
      projectGroupId: 'bots',
      name: owner.name,
      folderPath: `/home/me/.orca/bots/${owner.folder}`
    })
  )
}

function Sidebar(): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="flex w-[300px] flex-col bg-worktree-sidebar py-1 text-worktree-sidebar-foreground">
        <SidebarBotsSection onOpenBot={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  )
}

/** Before Accept: the invite row on top. */
export const invited = defineFixture({
  width: 300,
  store: STORE,
  setup: () => listed({ hosts: [], sharing: true, requests: [REQUEST] }),
  render: () => <Sidebar />
})

/** Right after Accept, as before this change: the invite is gone and nothing replaces it yet. */
export const acceptedBefore = defineFixture({
  width: 300,
  store: STORE,
  setup: () => listed({ hosts: [ACCEPTED], sharing: true, requests: [] }, { placeholder: false }),
  render: () => <Sidebar />
})

/** Right after Accept: the agent's row in the invite's place, connecting. */
export const acceptedConnecting = defineFixture({
  width: 300,
  store: STORE,
  setup: () => listed({ hosts: [ACCEPTED], sharing: true, requests: [] }),
  render: () => <Sidebar />
})

/** Its owner's computer can't be reached: the same row, disconnected. */
export const acceptedOffline = defineFixture({
  width: 300,
  store: STORE,
  setup: () =>
    listed({
      hosts: [{ ...ACCEPTED, accepting: false, link: 'offline' }],
      sharing: true,
      requests: []
    }),
  render: () => <Sidebar />
})

/** Its owner's computer is on but has as many connections as it takes: the row says that. */
export const acceptedHostFull = defineFixture({
  width: 300,
  store: STORE,
  setup: () =>
    listed({
      hosts: [{ ...ACCEPTED, accepting: false, link: 'offline', hostFull: true }],
      sharing: true,
      requests: []
    }),
  render: () => <Sidebar />
})

/** Clicked while connecting: the chat's loading cue, and the panel's connecting header over its chats. */
export const clickedWhileConnecting = defineFixture({
  width: 1100,
  store: STORE,
  setup: () => {
    listed({ hosts: [ACCEPTED], sharing: true, requests: [] })
    // A call to a host still connecting waits for its link.
    Reflect.set(window.api, 'runtimeEnvironments', {
      ...window.api.runtimeEnvironments,
      call: () => new Promise(() => {})
    })
    rememberSharedBotOpen(sharedPlaceholderListed(), async () => false)
  },
  render: () => (
    <div className="flex h-[420px]">
      <Sidebar />
      <div className="relative flex-1 border-x border-border">
        <SharedBotPendingPage />
      </div>
      <div className="w-[300px] bg-sidebar">
        <BotChatsTab bot={sharedPlaceholderListed()} />
      </div>
    </div>
  )
})

// The placeholder as the listing stamped it with its host.
function sharedPlaceholderListed(): Bot {
  return readHostBots(toRuntimeExecutionHostId(ACCEPTED.environmentId))[0]
}
