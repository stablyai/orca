import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { BotRow } from './BotRow'
import { startAvatarRequest } from './avatar-generation-requests'

function bot(id: string, name: string, avatar: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar,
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

const idle = bot('pic-idle', 'Disk Space', 'mascot:D1')
const making = bot('pic-making', 'Release manager', 'mascot:A1')

const row = (owner: Bot): React.JSX.Element => (
  <BotRow
    bot={owner}
    home={makeFolderWorkspace({
      id: owner.folderWorkspaceId,
      name: owner.name,
      folderPath: `/bots/${owner.folder}`
    })}
    isActive={false}
    onOpen={() => {}}
  />
)

// A picture being made for one bot: the run never answers, as one still in progress doesn't.
export const generating = defineFixture({
  width: 300,
  setup: () => {
    // The run reads the bot's picture revision first.
    stubBots([idle, making], undefined, { results: { 'bots.avatar.read': { revision: 0 } } })
    Reflect.set(window.api, 'avatarGeneration', {
      capability: async () => ({ agents: [] }),
      generate: () => new Promise(() => {}),
      cancel: async () => {}
    })
    startAvatarRequest({
      description: 'a fox in a hat',
      agent: 'codex',
      owner: { kind: 'bot', bot: making },
      host: { landed: () => {}, failed: () => {}, ended: () => {} }
    })
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col rounded-lg border border-border bg-worktree-sidebar py-1 pr-1.5 text-worktree-sidebar-foreground">
        {row(idle)}
        {row(making)}
      </div>
    </ConfirmationDialogProvider>
  )
})
