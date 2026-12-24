import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { NativeChatPaneHeader } from '../actions/NativeChatPaneHeader'
import { NativeChatDockTranscript } from '../dock/NativeChatDock'
import { NativeChatSessionTitle } from './NativeChatSessionTitle'

const WORKTREE = 'folder:fixture-workspace'
const LONG_NAME = 'Acme onboarding: migrate the billing exports and write the release notes'

const chatTab: Tab = {
  id: 'fixture-chat',
  entityId: 'fixture-session',
  worktreeId: WORKTREE,
  groupId: 'fixture-group',
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  label: 'Claude',
  customLabel: LONG_NAME,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

const terminalTab: TerminalTab = {
  id: 'fixture-terminal',
  worktreeId: WORKTREE,
  ptyId: null,
  title: '✳ Review the fixture data loader',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

const session: NativeChatLiveSession = {
  agent: 'claude',
  sessionId: chatTab.entityId,
  status: 'ready',
  readPhase: 'ready',
  messages: [1, 2, 3, 4].map((index) => ({
    id: `message-${index}`,
    role: 'assistant' as const,
    source: 'transcript' as const,
    timestamp: null,
    blocks: [
      {
        type: 'text' as const,
        text: 'The export job now writes one file per account. I checked the totals against the sample ledger and they match.'
      }
    ]
  })),
  hasMore: false,
  loadingEarlier: false,
  olderHistoryGeneration: 0,
  loadEarlier: async () => 'applied'
}

function scene(width: number, { terminal = false } = {}) {
  return defineFixture({
    width,
    store: {
      unifiedTabsByWorktree: {
        [WORKTREE]: [
          chatTab,
          {
            ...chatTab,
            id: 'fixture-terminal-unified',
            entityId: terminalTab.id,
            contentType: 'terminal',
            agentSessionAgent: undefined,
            label: terminalTab.title,
            customLabel: null
          }
        ]
      },
      tabsByWorktree: { [WORKTREE]: [terminalTab] }
    },
    render: () => (
      <div
        data-native-chat-root="true"
        className="native-chat-appearance relative flex h-80 flex-col bg-chat-pane ring-1 ring-border [container-type:size]"
      >
        {terminal ? null : (
          <NativeChatPaneHeader
            tabId={chatTab.id}
            worktreeId={WORKTREE}
            groupId={chatTab.groupId}
            nativeChat={{ sessionId: chatTab.entityId, agent: 'claude' }}
            focused
            colorScheme={undefined}
          />
        )}
        <NativeChatDockTranscript>
          <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
          <NativeChatSessionTitle
            tabId={terminal ? terminalTab.id : chatTab.id}
            belowPaneHeader={terminal}
          />
        </NativeChatDockTranscript>
      </div>
    )
  })
}

export const wide = scene(880)
export const narrowSplit = scene(340)
export const terminalOverlay = scene(640, { terminal: true })
