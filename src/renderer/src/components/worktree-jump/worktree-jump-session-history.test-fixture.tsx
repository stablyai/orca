import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { openAgentSessionHistoryModal } from '../right-sidebar/ai-vault/panel/agent-session-history-modal'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import AiVaultSessionHistoryDialog from '../right-sidebar/ai-vault/session-list/AiVaultSessionHistoryDialog'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type {
  AiVaultSearchHit,
  AiVaultSearchRequest,
  AiVaultSearchResponse
} from '#shared/ai-vault/search/ai-vault-search-types'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import { registerActiveWebEnvironmentReader } from '@/web/runtime/client/web-active-environment-ref'
import { makeGroup } from './worktree-jump-palette-test-fixtures'

function HistoryPaletteFixture() {
  const history = useAppStoreKey('activeModal', (modal) => modal === 'agent-session-history')
  return (
    <ConfirmationDialogProvider>
      <textarea aria-label="Fixture chat composer" defaultValue="Draft message" />
      <button
        type="button"
        onClick={() =>
          openAgentSessionHistoryModal({
            workspace: { worktreeId: 'wt-cn' },
            chatTabId: 'tab-chat-cn',
            initialQuery: 'roadmap',
            agent: 'codex'
          })
        }
      >
        Open /resume
      </button>
      <WorktreeJumpPalette />
      {history ? <AiVaultSessionHistoryDialog /> : null}
    </ConfirmationDialogProvider>
  )
}

export function makeSessionHistoryPaletteFixture(
  historySearchCase: ComponentFixture,
  tabs: readonly Tab[],
  unresolved = false,
  pairedBrowser = false
): ComponentFixture {
  const store = historySearchCase.store ?? {}
  const runtime = {
    id: 'fixture-runtime',
    name: 'Fixture paired host',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: 'fixture-runtime'
  }
  const other = {
    ...runtime,
    id: 'fixture-other',
    name: 'Other fixture host',
    preferredEndpointId: 'fixture-other'
  }
  return defineFixture({
    ...historySearchCase,
    store: {
      ...store,
      activeModal: 'none',
      ...(unresolved ? { runtimeEnvironments: [runtime, other] } : {}),
      activeWorktreeId: unresolved ? 'wt-unresolved' : 'wt-cn',
      groupsByWorktree: {
        ...store.groupsByWorktree,
        'wt-cn': [
          {
            ...makeGroup(
              'wt-cn',
              tabs.map((tab) => tab.id)
            ),
            activeTabId: 'tab-chat-cn'
          }
        ]
      },
      settings: {
        ...getDefaultSettings('/home/fixture'),
        aiVaultSearch: { enabled: true, historyDays: null }
      }
    },
    setup: () => {
      historySearchCase.setup?.()
      if (pairedBrowser) {
        Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
        registerActiveWebEnvironmentReader(() => runtime)
      }
      document.addEventListener('fixture-history-remove-runtime', () => {
        useAppStore.setState({ runtimeEnvironments: [other] })
      })
      const observeOrigin = (state: AppState) => {
        const id = state.activeWorktreeId
        const activeGroup = id
          ? state.groupsByWorktree[id]?.find(
              (group) => group.id === state.activeGroupIdByWorktree[id]
            )
          : null
        document.documentElement.dataset.fixtureHistoryOrigin = [id, activeGroup?.activeTabId].join(
          ':'
        )
      }
      observeOrigin(useAppStore.getState())
      subscribeAppStoreKeys(
        ['activeWorktreeId', 'groupsByWorktree', 'activeGroupIdByWorktree'],
        () => {
          observeOrigin(useAppStore.getState())
        }
      )
      // Only fixture data: a closed chat in another workspace, not an account's history.
      const api = window.api.aiVault
      const hit: AiVaultSearchHit = {
        agent: 'codex',
        executionHostId: 'local',
        sessionId: 'fixture-closed-roadmap',
        title: 'Archived roadmap review',
        cwd: '/work/billing-cleanup',
        branch: null,
        updatedAt: '2026-12-01T12:00:00Z',
        messageCount: 3,
        score: 1,
        source: { presence: 'present', filePath: '/fixture/closed-roadmap.jsonl' },
        evidence: null
      }
      Reflect.set(window.api, 'aiVault', {
        ...api,
        listSessions: async () => ({ sessions: [], issues: [], scannedAt: '2026-12-01T12:00:00Z' }),
        cancelListSessions: async () => {},
        searchSessions: async (
          request: AiVaultSearchRequest,
          scope: string
        ): Promise<AiVaultSearchResponse> => {
          document.documentElement.dataset.fixtureHistorySearchScope = scope
          document.documentElement.dataset.fixtureHistorySearchQuery = request.query
          const count = Number(document.documentElement.dataset.fixtureHistorySearchCount ?? '0')
          document.documentElement.dataset.fixtureHistorySearchCount = String(count + 1)
          if (pairedBrowser && scope !== 'runtime:fixture-runtime') {
            return { kind: 'unavailable', reason: 'no-service' }
          }
          return {
            kind: 'results',
            hits:
              request.query === 'roadmap' && scope === 'local'
                ? request.within?.kind === 'workspace' && request.within.worktreeId === 'wt-cn'
                  ? [
                      {
                        ...hit,
                        sessionId: 'fixture-resumable-roadmap',
                        title: 'Workspace roadmap review',
                        cwd: '/work/centralized-notification'
                      }
                    ]
                  : !request.within
                    ? [hit]
                    : []
                : [],
            page: { cursor: null, hasMore: false },
            generation: 1,
            truncated: { candidates: false, snippets: 0, query: false, freshness: false },
            durationMs: 0
          }
        }
      })
    },
    render: () => <HistoryPaletteFixture />,
    interact: async (frame) => {
      frame.querySelector<HTMLTextAreaElement>('textarea')?.focus()
      appStoreActions.openModal('worktree-palette')
      await historySearchCase.interact?.(frame)
    }
  })
}
