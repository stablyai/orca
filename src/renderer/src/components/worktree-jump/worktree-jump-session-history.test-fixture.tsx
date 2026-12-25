import { defineFixture, type ComponentFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { fixtureHistoryResume } from './worktree-jump-history-resume.test-fixture'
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
import {
  getActiveWebEnvironmentOrNull,
  registerActiveWebEnvironmentReader
} from '@/web/runtime/client/web-active-environment-ref'
import { uncheckedRuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { StoredWebRuntimeEnvironment } from '@/web/pairing/web-runtime-environment'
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
  let teardown: (() => void) | undefined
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
      const previousFlag = Reflect.getOwnPropertyDescriptor(window, '__ORCA_WEB_CLIENT__')
      const previousRuntime = window.api.runtime
      const previousRuntimeApi = window.api.runtimeEnvironments
      const previousVaultApi = window.api.aiVault
      const listeners = new AbortController()
      let restoreReader = () => {}
      let stopOrigin = () => {}
      let searchSettledTimer: ReturnType<typeof setTimeout> | undefined
      teardown = () => {
        listeners.abort()
        clearTimeout(searchSettledTimer)
        stopOrigin()
        restoreReader()
        if (previousFlag) {
          Reflect.defineProperty(window, '__ORCA_WEB_CLIENT__', previousFlag)
        } else {
          Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
        }
        Reflect.set(window.api, 'runtime', previousRuntime)
        Reflect.set(window.api, 'runtimeEnvironments', previousRuntimeApi)
        Reflect.set(window.api, 'aiVault', previousVaultApi)
        const data = document.documentElement.dataset
        delete data.fixtureHistoryOrigin
        delete data.fixtureHistorySearchScope
        delete data.fixtureHistorySearchQuery
        delete data.fixtureHistorySearchCount
        delete data.fixtureHistorySearchSettled
        delete data.fixtureHistoryLoadedPair
      }
      historySearchCase.setup?.()
      document.addEventListener(
        'fixture-history-await-search-settled',
        () => {
          clearTimeout(searchSettledTimer)
          const data = document.documentElement.dataset
          delete data.fixtureHistorySearchSettled
          // Negative call-count assertions must outlive the 250 ms search debounce.
          searchSettledTimer = setTimeout(() => {
            data.fixtureHistorySearchSettled = 'true'
          }, 300)
        },
        { signal: listeners.signal }
      )
      if (pairedBrowser) {
        Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
        let current: StoredWebRuntimeEnvironment | null = runtime
        const statusListeners = new Set<
          Parameters<typeof window.api.runtimeEnvironments.onStatusChanged>[0]
        >()
        restoreReader = registerActiveWebEnvironmentReader(() => current)
        const runtimeApi = window.api.runtimeEnvironments
        Reflect.set(window.api, 'runtimeEnvironments', {
          ...runtimeApi,
          onStatusChanged: (callback: Parameters<typeof runtimeApi.onStatusChanged>[0]) => {
            statusListeners.add(callback)
            return () => {
              statusListeners.delete(callback)
            }
          }
        })
        document.addEventListener(
          'fixture-history-replace-pair',
          () => {
            current = { ...runtime, pairingRevision: 2 }
            for (const callback of statusListeners) {
              callback(
                uncheckedRuntimeHostStatusSnapshot(
                  { environmentId: runtime.id, pairingRevision: 2 },
                  2
                )
              )
            }
          },
          { signal: listeners.signal }
        )
        document.addEventListener(
          'fixture-history-remove-pair',
          () => {
            current = null
            for (const callback of statusListeners) {
              callback({
                ...uncheckedRuntimeHostStatusSnapshot(
                  { environmentId: runtime.id, pairingRevision: 2 },
                  3
                ),
                retired: true
              })
            }
          },
          { signal: listeners.signal }
        )
      }
      document.documentElement.dataset.fixtureHistoryLoadedPair =
        getActiveWebEnvironmentOrNull('loaded')?.id ?? ''
      document.addEventListener(
        'fixture-history-replace-opening',
        () => {
          appStoreActions.openModal('agent-session-history', {
            mode: 'browse',
            initialQuery: 'second request'
          })
        },
        { signal: listeners.signal }
      )
      document.addEventListener(
        'fixture-history-remove-runtime',
        () => {
          useAppStore.setState({ runtimeEnvironments: [other] })
        },
        { signal: listeners.signal }
      )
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
      stopOrigin = subscribeAppStoreKeys(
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
        resumeCommand: 'fixture resume',
        evidence: null
      }
      Reflect.set(window.api, 'aiVault', {
        ...api,
        listSessions: async () => ({ sessions: [], issues: [], scannedAt: '2026-12-01T12:00:00Z' }),
        cancelListSessions: async () => {},
        prepareSessionResume: fixtureHistoryResume(listeners.signal),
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
    teardown: () => {
      teardown?.()
      teardown = undefined
      historySearchCase.teardown?.()
    },
    render: () => <HistoryPaletteFixture />,
    interact: async (frame) => {
      frame.querySelector<HTMLTextAreaElement>('textarea')?.focus()
      appStoreActions.openModal('worktree-palette')
      await historySearchCase.interact?.(frame)
    }
  })
}
