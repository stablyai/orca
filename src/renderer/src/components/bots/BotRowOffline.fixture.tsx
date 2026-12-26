import { defineFixture } from '../../component-fixtures/component-fixture'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { BotRow } from './sidebar/rows/BotRow'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/sidebar/bot-sidebar-view'

const DOWN_HOST: ExecutionHostId = 'runtime:down'

// Stored `local`: the listing stamps the paired server's host id over it at publish.
const pairedBot: Bot = {
  id: 'offline-paired',
  name: 'Paired bot',
  hostId: 'local',
  folder: 'offline-paired',
  folderWorkspaceId: 'fw-offline-paired',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-offline-paired',
  createdAt: 1,
  updatedAt: 1
}

// The row reads the stamped copy the listing published, not the stored `local` original.
const offlineBot = stampBotHost(DOWN_HOST, pairedBot)

function row(): React.JSX.Element {
  return (
    <div
      className="flex flex-col rounded-lg border border-border bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground"
      style={{ width: 280 }}
    >
      <BotRow
        bot={offlineBot}
        home={makeFolderWorkspace({
          id: pairedBot.folderWorkspaceId,
          name: pairedBot.name,
          folderPath: `/bots/${pairedBot.folder}`
        })}
        isActive={false}
        onOpen={() => {}}
      />
    </div>
  )
}

function render(): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="w-fit bg-background p-3">{row()}</div>
    </ConfirmationDialogProvider>
  )
}

function setup(): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: DOWN_HOST, state: 'offline' }
    ],
    updateNeeded: []
  })
  publishBots([pairedBot], { threadReplies: false, webhooks: undefined }, DOWN_HOST)
  stubBots([])
}

/** The line says Disconnected; the corner badge stays clear. */
export const offline = defineFixture({
  width: 340,
  setup,
  render
})

/** No line at all: the Unplug badge at the avatar's corner is the offline cue. */
export const offlineCompact = defineFixture({
  width: 340,
  store: { botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, compactRows: true } },
  setup,
  render
})
