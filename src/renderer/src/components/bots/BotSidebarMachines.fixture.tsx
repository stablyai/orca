import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import {
  noteBotMachineGroupsRead,
  resetBotMachineGroupsClient
} from '@/lib/bot-machine-groups-client'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import {
  EMPTY_BOT_MACHINE_GROUPS,
  botMachineMemberKey,
  foldBotMachine,
  moveBotsToMachine,
  renameBotMachine,
  type BotMachineGroups
} from '../../../../shared/bots/bot-machine-groups'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './SidebarBotsSection'
import { BOT_FOLDER_KEY, notifyBotFolders } from './bot-folder-preference'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

// Fixture data only: made-up bots on three made-up hosts. VanPelt runs an Orca too old to say
// which machine it is, so its section comes from the host this window knows it as.
const NOW = Date.now()
const RS: ExecutionHostId = 'runtime:rs4000'
const VANPELT: ExecutionHostId = 'runtime:vanpelt'
const MAC_ID = 'bbbbbbbb-0000-4000-8000-000000000002'
const RS_ID = 'aaaaaaaa-0000-4000-8000-000000000001'

const HOST_OF = new Map<string, ExecutionHostId>()
function bot(id: string, name: string, mascot: BotMascotId, hostId: ExecutionHostId): Bot {
  HOST_OF.set(id, hostId)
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
    createdAt: 1,
    updatedAt: 1
  }
}

const assistant = bot('assistant', 'Personal Assistant', 'H1', 'local')
const macOperator = bot('mac-operator', 'Mac Operator', 'B1', 'local')
const foreman = bot('foreman', 'Development Foreman', 'K2', RS)
const devOperator = bot('dev-operator', 'Dev Operator', 'F1', RS)
const keyEscrow = bot('keyescrow-builder', 'KeyEscrow Builder', 'D1', RS)
const vanPelt = bot('vanpelt-builder', 'VanPelt Builder', 'M1', VANPELT)
const ALL = [assistant, macOperator, foreman, devOperator, keyEscrow, vanPelt]

const working = (owner: Bot, text: string): AgentStatusEntry => ({
  paneKey: chatPaneKey(`chat-${owner.id}`),
  worktreeId: folderWorkspaceKey(owner.folderWorkspaceId),
  agentType: 'claude',
  prompt: '',
  state: 'working',
  updatedAt: NOW - 10_000,
  stateStartedAt: NOW - 10_000,
  stateHistory: [],
  lastAssistantMessage: text
})
const statuses = [
  working(foreman, 'Routing the failing build'),
  working(keyEscrow, 'Building the escrow service')
]

function environment(id: string, name: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: id
  }
}

type Scene = {
  bots?: readonly Bot[]
  groups?: BotMachineGroups
  /** Bot ids filed in one folder, to show a folder with members on two machines. */
  folder?: readonly string[]
  menuOn?: string
}

const titled = renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS_ID, 'RS4000', 10)

function scene({ bots = ALL, groups = titled, folder, menuOn }: Scene = {}) {
  const on = (hostId: ExecutionHostId) => bots.filter((owner) => HOST_OF.get(owner.id) === hostId)
  return defineFixture({
    width: 300,
    store: {
      runtimeEnvironments: [
        environment('rs4000', 'build-server-4000'),
        environment('vanpelt', 'VanPelt')
      ],
      runtimeStatusByEnvironmentId: new Map(
        ['rs4000', 'vanpelt'].map((id) => [
          id,
          { status: createCompatibleRuntimeStatusResponse(id).result, checkedAt: 1 }
        ])
      ),
      folderWorkspaces: bots.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `~/.orca/bots/${owner.folder}`,
          executionHostId: HOST_OF.get(owner.id)
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(statuses.map((entry) => [entry.paneKey, entry]))
    },
    setup: () => {
      const keys = (folder ?? []).map((id) =>
        botSidebarEntryKey({ hostId: HOST_OF.get(id) ?? 'local', id })
      )
      if (keys.length) {
        localStorage.setItem(
          BOT_FOLDER_KEY,
          JSON.stringify({
            folders: [{ id: 'builders', name: 'Builders', icon: 'Layers', folded: false, keys }],
            loose: []
          })
        )
      } else {
        localStorage.removeItem(BOT_FOLDER_KEY)
      }
      notifyBotFolders()
      const hosts: ExecutionHostId[] = ['local', RS, VANPELT]
      const present = hosts.filter((hostId) => on(hostId).length > 0)
      setBotHostListing({
        hosts: present.map((hostId) => ({ hostId, state: 'live' })),
        updateNeeded: []
      })
      const answer = { threadReplies: false, webhooks: undefined }
      stubBots(on('local'))
      for (const hostId of present.filter((id) => id !== 'local')) {
        publishBots(on(hostId), answer, hostId)
      }
      stubServerBots({ rs4000: on(RS), vanpelt: on(VANPELT) })
      // What each host's bots.list says of itself and of this person's layout; VanPelt says neither.
      resetBotMachineGroupsClient()
      noteBotMachineGroupsRead('local', {
        botMachine: { id: MAC_ID, name: 'macbook' },
        botMachineGroups: groups
      })
      if (on(RS).length > 0) {
        noteBotMachineGroupsRead(RS, {
          botMachine: { id: RS_ID, name: 'build-server-4000' },
          botMachineGroups: groups
        })
      }
    },
    interact: menuOn
      ? async (frame) => {
          const row = [...frame.querySelectorAll<HTMLElement>('[data-worktree-card-surface]')].find(
            (element) => element.textContent?.includes(menuOn)
          )
          const box = row?.getBoundingClientRect()
          row?.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              clientX: (box?.left ?? 0) + 40,
              clientY: (box?.top ?? 0) + 12
            })
          )
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      : undefined,
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
          <div className="px-3 pb-1 text-[11px] text-muted-foreground">
            Fixture data · not a live Orca
          </div>
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

/** Three machines: RS4000 renamed, the Mac under its hostname, VanPelt from an older Orca. */
export const machines = scene()

/** RS4000 folded, and KeyEscrow Builder listed under the Mac by the person's own move. */
export const foldedAndMoved = scene({
  groups: moveBotsToMachine(
    foldBotMachine(titled, RS_ID, true, 11),
    [{ key: botMachineMemberKey(RS_ID, keyEscrow.id), homeMachineId: RS_ID }],
    MAC_ID,
    12
  )
})

/** One known machine still gets its header. */
export const oneMachine = scene({
  bots: [assistant, macOperator],
  groups: EMPTY_BOT_MACHINE_GROUPS
})

/** A folder with members on two machines heads each machine's members. */
export const mixedFolder = scene({ folder: [vanPelt.id, keyEscrow.id, macOperator.id] })

/** A bot's menu with Move to machine. */
export const moveMenu = scene({ menuOn: 'KeyEscrow Builder' })
