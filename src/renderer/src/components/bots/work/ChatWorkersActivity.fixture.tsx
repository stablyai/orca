import { defineFixture } from '../../../component-fixtures/component-fixture'
import { botPanelPage, fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeStructuredChatTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import NativeChatView from '@/components/native-chat/NativeChatView'
import {
  getOrCreateStructuredReadOwner,
  retireStructuredAgentSessionReadOwner,
  structuredReadOwnerKey
} from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import type { StructuredAgentSessionReadSnapshot } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
import { closeWorkerChatPanel } from '@/lib/worker-chat-panel'
import { ChatWorkersActivity } from './ChatWorkersActivity'

const local = { kind: 'local' } as const
const parent = '0b1f6a52-6d0e-4b43-9a52-3f1f5b1c7a10'
const workerChat = '7c2d9e41-15a8-4c0f-8f6e-92d0c4b7ae33'
const home = folderWorkspaceKey(fixtureCos.folderWorkspaceId)
const workerHome = folderWorkspaceKey('fixture-worker-workspace')

function publishChat(sessionId: string, messages: readonly ['user' | 'assistant', string][]): void {
  const snapshot: StructuredAgentSessionReadSnapshot = {
    state: {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      status: 'ready',
      items: messages.map(([role, text], index) => ({
        itemId: `${sessionId}-${index}`,
        revision: 1,
        sequence: index + 1,
        observedAt: Date.now() - 60_000 + index,
        body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
      }))
    },
    loadingOlder: false,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: false,
    current: true
  }
  const noSubscription = () => () => {}
  retireStructuredAgentSessionReadOwner(sessionId, local)
  getOrCreateStructuredReadOwner(structuredReadOwnerKey(sessionId, local), () => ({
    getSnapshot: () => snapshot,
    subscribe: noSubscription,
    activate: noSubscription,
    retain: noSubscription,
    retainHistory: noSubscription,
    subscribeCommandsChanged: noSubscription,
    trimHistory: () => {},
    keepPageFrom: () => {},
    dispose: () => {},
    loadOlder: async () => 'exhausted',
    admit: async () => {},
    trackSend: () => ({ issue: () => {}, settle: () => {} }),
    publishCreated: () => {}
  }))
}

function worker(
  id: string,
  title: string,
  rest: Partial<OrchestrationSessionWorker>
): OrchestrationSessionWorker {
  return {
    dispatchId: id,
    taskId: id,
    runId: 'fixture-run',
    title,
    agent: 'claude',
    state: 'working',
    activity: 'working',
    liveness: 'live',
    host: 'local',
    address: id,
    worktreeId: workerHome,
    paneKey: null,
    chatSessionId: null,
    startedAt: Date.now() - 185_000,
    settledAt: null,
    ...rest
  }
}

function workersFixture(interact?: (frame: HTMLElement) => Promise<void>) {
  return defineFixture({
    width: 1120,
    store: {
      ...botPanelPage(false, null),
      activeWorktreeId: home,
      unifiedTabsByWorktree: {
        [home]: [
          makeStructuredChatTab({
            id: 'fixture-parent-tab',
            groupId: 'fixture-parent-group',
            worktreeId: home,
            entityId: parent,
            label: 'Plan the release',
            agentSessionAgent: 'claude'
          })
        ],
        [workerHome]: [
          makeStructuredChatTab({
            id: 'fixture-worker-tab',
            groupId: 'fixture-worker-group',
            worktreeId: workerHome,
            entityId: workerChat,
            label: 'Check the import screen',
            agentSessionAgent: 'claude'
          })
        ]
      },
      groupsByWorktree: {
        [home]: [
          makeTabGroup({
            id: 'fixture-parent-group',
            worktreeId: home,
            activeTabId: 'fixture-parent-tab',
            tabOrder: ['fixture-parent-tab']
          })
        ]
      },
      activeGroupIdByWorktree: { [home]: 'fixture-parent-group' }
    },
    setup: () => {
      closeWorkerChatPanel()
      publishChat(parent, [
        ['user', 'Split the release into workers and keep me posted.'],
        [
          'assistant',
          [
            '**Needs you:** Check the import screen.',
            '**Working:** [the changelog](dispatch:run).',
            '**Idle:** Review the settings copy.',
            '**Done:** Bump the version. Nothing else is open.'
          ].join('\n\n')
        ]
      ])
      publishChat(workerChat, [
        ['user', 'Check the import screen on a small window.'],
        ['assistant', 'The import button is cut off below 900 px. Should I wrap the toolbar?']
      ])
      stubBots([], undefined, {
        results: {
          'pairedServerAsks.list': { cards: [] },
          'orchestration.sessionWorkers': {
            workers: [
              worker('ask', 'Check the import screen', {
                activity: 'waiting',
                chatSessionId: workerChat
              }),
              worker('run', 'Update the changelog', { progressNote: 'Reading merged changes' }),
              worker('rest', 'Review the settings copy', { activity: 'done' }),
              worker('end', 'Bump the version', { state: 'completed', settledAt: Date.now() })
            ],
            workerNotices: true
          }
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex h-[620px]">
          <div className="min-w-0 flex-1">
            <NativeChatView
              mode="structured"
              agent="claude"
              tabId="fixture-parent-tab"
              sessionId={parent}
              target={local}
              isVisible
              isFocusedGroup
            />
          </div>
          <div className="flex w-[400px] flex-col border-l border-sidebar-border">
            <ChatWorkersActivity />
          </div>
        </div>
      </ConfirmationDialogProvider>
    ),
    interact
  })
}

export const list = workersFixture()

export const opened = workersFixture(async (frame) => {
  const row = await waitFor(() =>
    [...frame.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Check the import screen')
    )
  )
  row.click()
  await waitFor(() => frame.querySelector('[aria-label="Open in a tab"]'))
})

export const openedFromMessage = workersFixture(async (frame) => {
  const link = await waitFor(() =>
    [...frame.querySelectorAll<HTMLElement>('a[role="link"]')].find(
      (each) => each.textContent === 'Check the import screen'
    )
  )
  link.click()
  await waitFor(() => frame.querySelector('[aria-label="Open in a tab"]'))
})

async function waitFor<T>(read: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const found = read()
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('The fixture never showed what it waits for')
}
