import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import AiVaultSessionHistoryDialog from '../right-sidebar/ai-vault/session-list/AiVaultSessionHistoryDialog'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type {
  AiVaultSearchHit,
  AiVaultSearchRequest,
  AiVaultSearchResponse
} from '../../../../shared/ai-vault/search/ai-vault-search-types'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import { makeGroup } from './worktree-jump-palette-test-fixtures'

function HistoryPaletteFixture() {
  const history = useAppStoreKey('activeModal', (modal) => modal === 'agent-session-history')
  return (
    <ConfirmationDialogProvider>
      <WorktreeJumpPalette />
      {history ? <AiVaultSessionHistoryDialog /> : null}
    </ConfirmationDialogProvider>
  )
}

export function makeSessionHistoryPaletteFixture(
  historySearchCase: ComponentFixture,
  tabs: readonly Tab[]
): ComponentFixture {
  const store = historySearchCase.store ?? {}
  return defineFixture({
    ...historySearchCase,
    store: {
      ...store,
      activeWorktreeId: 'wt-cn',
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
        ): Promise<AiVaultSearchResponse> => ({
          kind: 'results',
          hits: request.query === 'roadmap' && !request.within && scope === 'local' ? [hit] : [],
          page: { cursor: null, hasMore: false },
          generation: 1,
          truncated: { candidates: false, snippets: 0, query: false, freshness: false },
          durationMs: 0
        })
      })
    },
    render: () => <HistoryPaletteFixture />
  })
}
