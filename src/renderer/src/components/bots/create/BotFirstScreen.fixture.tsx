import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { NativeChatFirstScreen } from '#shared/bots/create/bot-first-screen'
import { BotFirstScreen } from './BotFirstScreen'

const builder: Bot = {
  id: 'bot-builder',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'fw-builder',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const owner = {
  target: { kind: 'local' as const },
  sessionId: 'session-builder',
  worktreeId: folderWorkspaceKey(builder.folderWorkspaceId)
}

function screen(firstScreen: NativeChatFirstScreen): React.JSX.Element {
  return (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <div className="native-chat-appearance relative h-[520px] bg-background">
        <BotFirstScreen firstScreen={firstScreen} startFailure={null} isVisible={false} />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

const fixture = (firstScreen: Omit<NativeChatFirstScreen, 'kickoffId'>) =>
  defineFixture({
    width: 720,
    setup: () => stubBots([builder]),
    render: () => screen({ ...firstScreen, kickoffId: 'kickoff' })
  })

export const starting = fixture({ phase: 'starting', turn: [], refused: null })

export const failed = fixture({
  phase: 'failed',
  turn: [],
  refused: { reason: 'Claude couldn’t start.', providerDetail: 'claude exited with code 1' }
})
