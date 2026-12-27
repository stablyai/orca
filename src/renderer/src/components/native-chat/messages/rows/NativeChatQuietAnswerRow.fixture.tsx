import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../../../shared/bot-types'
import { mascotAvatar } from '../../../../../../shared/bot-avatar'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { MessageRow } from './NativeChatMessageRow'

const SCOUT: Bot = {
  id: 'scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: mascotAvatar('K2'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-scout',
  createdAt: 1,
  updatedAt: 1
}
const HOME = {
  target: { kind: 'local' as const },
  sessionId: 'chat-scout',
  worktreeId: folderWorkspaceKey('fw-scout')
}

function Quiet({ id, text }: { id: string; text: string }) {
  return (
    <MessageRow
      message={{
        id,
        role: 'assistant',
        timestamp: Date.UTC(2026, 10, 17, 1, 46),
        source: 'transcript',
        blocks: [{ type: 'text', text }]
      }}
      expandSignal={false}
      onScrollMessageToTop={() => {}}
    />
  )
}

// A bot's quiet results as the transcript draws them: its words, else "Nothing to report".
export const quietResults = defineFixture({
  width: 640,
  setup: () => stubBots([SCOUT]),
  render: () => (
    <NativeChatVisualOwnerContext.Provider value={HOME}>
      <div className="native-chat-appearance space-y-6 p-4">
        <Quiet id="silent" text="NO_REPLY" />
        <Quiet id="said" text={'Checked the open reviews; nothing needs a reply.\n\nNO_REPLY'} />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
})
