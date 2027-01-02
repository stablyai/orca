import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '#shared/bot-types'
import type { NativeChatBlock, NativeChatMessage } from '#shared/native-chat/native-chat-types'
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

const CLI = '"${ORCA_CLI_COMMAND:-orca}"'

const bash = (callId: string, command: string): NativeChatBlock => ({
  type: 'tool-call',
  name: 'Bash',
  callId,
  input: { command }
})

const result = (callId: string, output: string): NativeChatBlock => ({
  type: 'tool-result',
  callId,
  output,
  isError: false
})

function turn(): NativeChatMessage[] {
  return [
    {
      id: 'first-turn',
      role: 'assistant',
      source: 'transcript',
      timestamp: 1,
      blocks: [
        bash('1', `${CLI} repo list`),
        result('1', 'r1  orca  /src/orca\nr2  api  /src/api'),
        bash('2', "gh search prs --author=@me --state=open --limit 100 --jq '.[]'"),
        result('2', 'stablyai/orca#388 bots: take over workspaces\nstablyai/orca#30410 Retry'),
        bash('3', `${CLI} linear list-issues --assignee me --state open --limit 50`),
        result('3', 'ENG-1  Todo  me  Bot onboarding'),
        bash('4', `${CLI} worktree ps --since 7d`)
      ]
    }
  ]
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

// A new bot's first turn, reading its owner's workspaces.
export const readingWorkspaces = fixture({ phase: 'starting', turn: turn(), refused: null })

export const failed = fixture({
  phase: 'failed',
  turn: [],
  refused: { reason: 'Claude couldn’t start.', providerDetail: 'claude exited with code 1' }
})
