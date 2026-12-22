import { DndContext } from '@dnd-kit/core'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import TabBar from '../TabBar'

const noop = (): void => {}
const FIXTURE_REPO_ID = 'fixture-repo'
const FIXTURE_PANE_KEY = 'tab-0:11111111-1111-4111-8111-111111111111'
const RUNNING_ID = '2f6b41d8-3c1e-4a57-9d20-6be1f0a7c935'

function createMenuInWorkspace(
  name: string,
  agentRunning = false
): Pick<ComponentFixture, 'store' | 'render'> {
  const path = `/fixture/${name}`
  const worktreeId = `${FIXTURE_REPO_ID}::${path}`
  const tab = {
    id: 'tab-0',
    worktreeId,
    ptyId: null,
    title: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  return {
    store: {
      repos: [
        {
          id: FIXTURE_REPO_ID,
          path: '/fixture/repo',
          displayName: 'sample-app',
          badgeColor: '#3b82f6',
          addedAt: 0
        }
      ],
      worktreesByRepo: {
        [FIXTURE_REPO_ID]: [
          {
            id: worktreeId,
            repoId: FIXTURE_REPO_ID,
            path,
            head: 'main',
            branch: 'main',
            isBare: false,
            isMainWorktree: true,
            displayName: 'main',
            comment: '',
            linkedIssue: null,
            linkedLinearIssue: null,
            linkedPR: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0
          }
        ]
      },
      activeWorktreeId: worktreeId,
      settings: {
        ...getDefaultSettings('/fixture'),
        nativeChatProviders: {}
      },
      detectedAgentIds: ['claude', 'codex'],
      isDetectingAgents: false,
      tabsByWorktree: { [worktreeId]: [tab] },
      agentStatusByPaneKey: acceptedAgentStatuses(
        agentRunning
          ? [
              [
                FIXTURE_PANE_KEY,
                {
                  paneKey: FIXTURE_PANE_KEY,
                  worktreeId,
                  tabId: tab.id,
                  agentType: 'claude',
                  providerSession: { key: 'session_id', id: RUNNING_ID },
                  state: 'working',
                  prompt: '',
                  updatedAt: 0,
                  stateStartedAt: 0,
                  stateHistory: []
                }
              ]
            ]
          : []
      )
    },
    render: () => (
      <div className="h-[360px] bg-background">
        <DndContext>
          <div className="@container/tab-strip h-8 bg-card">
            <TabBar
              tabs={[tab]}
              activeTabId="tab-0"
              activeTabType="terminal"
              worktreeId={worktreeId}
              groupId="tab-create-menu-group"
              expandedPaneByTabId={{}}
              showAgentLaunchItems
              onActivate={noop}
              onClose={noop}
              onCloseOthers={noop}
              onCloseToRight={noop}
              onCloseToLeft={noop}
              onNewTerminalTab={noop}
              onNewBrowserTab={noop}
              onNewFileTab={noop}
              onSetCustomTitle={noop}
              onSetTabColor={noop}
              onTogglePaneExpand={noop}
            />
          </div>
        </DndContext>
      </div>
    )
  }
}

async function waitFor(frame: HTMLElement, selector: string): Promise<HTMLElement | null> {
  for (let i = 0; i < 40; i += 1) {
    const element = frame.ownerDocument.querySelector<HTMLElement>(selector)
    if (element) {
      return element
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return null
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

async function openCreateMenu(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>(
    '[data-contextual-tour-target="tab-create-menu"]'
  )
  trigger?.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
  trigger?.click()
  await waitFor(frame, '[role="menu"]')
  await settle()
}

export const createMenuOpen = defineFixture({
  width: 480,
  ...createMenuInWorkspace('workspace'),
  interact: openCreateMenu
})

function forkSource(
  overrides: Pick<AiVaultSession, 'agent' | 'sessionId' | 'title' | 'cwd'> & { hoursAgo: number }
): AiVaultSession {
  const { hoursAgo, ...session } = overrides
  return {
    ...session,
    id: `local:${session.sessionId}`,
    executionHostId: 'local',
    branch: 'main',
    model: null,
    filePath: `/fixture/sessions/${session.sessionId}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    modifiedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    messageCount: 12,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

function forkSources(cwd: string): AiVaultSession[] {
  return [
    forkSource({
      agent: 'claude',
      sessionId: RUNNING_ID,
      title: 'Add rate limiting to the upload endpoint',
      cwd,
      hoursAgo: 0
    }),
    forkSource({
      agent: 'codex',
      sessionId: '01998c4e-7a10-7f42-8b3d-90c1d2e4f5a6',
      title: 'Fix flaky checkout test',
      cwd,
      hoursAgo: 3
    }),
    forkSource({
      agent: 'claude',
      sessionId: 'b81d3f07-5e92-4c6a-a1f4-27d9c03e8b15',
      title: 'Work out why the nightly export writes two copies of every invoice row',
      cwd: `${cwd}/packages/export`,
      hoursAgo: 26
    }),
    forkSource({
      agent: 'codex',
      sessionId: '01997b20-11c8-7d05-9e6f-4a83b5c7d9e1',
      title: 'Draft the settings migration',
      cwd: '/fixture/other/sample-api',
      hoursAgo: 50
    }),
    forkSource({
      agent: 'claude',
      sessionId: 'd4a90c62-8f3b-4e17-b5c8-1f70e6a2d938',
      title: 'Review the checkout copy',
      cwd: '/fixture/other/marketing-site-redesign-2026',
      hoursAgo: 24 * 40
    })
  ]
}

function forkCard(
  name: string,
  listSessions: (sessions: AiVaultSession[]) => Promise<AiVaultSession[]>,
  { query = '', agentRunning = false } = {}
): ComponentFixture {
  return defineFixture({
    width: 800,
    ...createMenuInWorkspace(name, agentRunning),
    setup: () => {
      window.api.aiVault.listSessions = async (): Promise<AiVaultListResult> => ({
        sessions: await listSessions(forkSources(`/fixture/${name}`)),
        issues: [],
        scannedAt: new Date().toISOString()
      })
    },
    interact: async (frame) => {
      await openCreateMenu(frame)
      const row = [
        ...frame.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup]')
      ].find((item) => item.textContent?.startsWith('Fork session'))
      row?.click()
      const input = await waitFor(
        frame,
        '[data-slot="dropdown-menu-sub-content"] [data-slot="command-input"]'
      )
      if (query && input instanceof HTMLInputElement) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          query
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await settle()
    }
  })
}

const listed = async (sessions: AiVaultSession[]) => sessions

export const forkSession = forkCard('fork', listed, { agentRunning: true })
export const forkSessionSearch = forkCard('fork-search', listed, { query: 'checkout' })
export const forkSessionUnlistedId = forkCard('fork-id', listed, {
  query: '7c1e09ab-52d4-4f0e-9b1a-3d6f8a2c4e10'
})
export const forkSessionEmpty = forkCard('fork-empty', async () => [])
export const forkSessionLoading = forkCard('fork-loading', () => new Promise(() => {}))
export const forkSessionFailed = forkCard(
  'fork-failed',
  async () => {
    throw new Error('EACCES: permission denied, scandir /fixture/sessions')
  },
  { agentRunning: true }
)
