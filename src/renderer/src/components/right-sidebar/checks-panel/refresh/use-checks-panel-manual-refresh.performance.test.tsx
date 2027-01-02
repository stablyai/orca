// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '#shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { useChecksPanelManualRefresh } from './use-checks-panel-manual-refresh'
import type { ChecksPanelGroups } from '../panel/panel-groups'
import { countIo, expectIoAtScale, wrapIo } from '#shared/testing/operation-count.test-support'

const ENV_ID = 'wsl-env'
const WSL_REPO = {
  id: 'repo-wsl',
  path: '/home/user/repo',
  kind: 'git',
  connectionId: null,
  executionHostId: `runtime:${ENV_ID}`
}
const BRANCH = 'feature'
const FIXED_CHECKED_AT_MS = 1_700_000_000_000
const PR: PRInfo = {
  number: 7,
  title: 'Fixture PR',
  state: 'open',
  url: 'https://github.com/o/r/pull/7',
  checksStatus: 'success',
  updatedAt: '2026-12-17T00:00:00Z',
  mergeable: 'UNKNOWN',
  headSha: 'abc'
}

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache(ENV_ID)
  useAppStore.getState().clearRuntimeEnvironmentStatus(ENV_ID)
  useAppStore.setState({
    repos: [],
    runtimeEnvironments: [],
    wslHostStatuses: {},
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
})

type Scenario = 'local' | 'ready' | 'idle' | 'distro-stopped' | 'unresolved'

function seedRefresh(scenario: Scenario) {
  const unresolved = scenario === 'unresolved'
  const wslState = scenario === 'local' || unresolved ? null : scenario
  const repo = wslState ? WSL_REPO : { ...WSL_REPO, executionHostId: null }
  let prReads = 0
  let cardReads = 0
  const readPR = wrapIo('rpc', () => {
    prReads += 1
    return unresolved
      ? { kind: 'no-pr', fetchedAt: prReads }
      : { kind: 'found', pr: { ...PR, title: `PR Read #${prReads}` }, fetchedAt: prReads }
  })
  const readCard = wrapIo('rpc', () => {
    cardReads += 1
    return {
      review: {
        ...PR,
        provider: unresolved ? 'gitlab' : 'github',
        title: `Card Read #${cardReads}`
      },
      readOutcome: 'provider'
    }
  })
  vi.stubGlobal('api', {
    gh: wslState ? {} : { refreshPRNow: async () => readPR() },
    hostedReview: wslState ? {} : { forBranch: async () => readCard() },
    runtimeEnvironments: !wslState
      ? undefined
      : {
          call: async (args: { method: string }) => {
            if (args.method === 'status.get') {
              return {
                id: 'status-1',
                ok: true,
                result: {
                  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                  runtimeId: 'runtime-1'
                },
                _meta: { runtimeId: 'runtime-1' }
              }
            }
            if (args.method === 'hostedReview.forBranch') {
              return {
                id: 'review-1',
                ok: true,
                result: readCard(),
                _meta: { runtimeId: 'runtime-1' }
              }
            }
            throw new Error(`Unexpected RPC call: ${args.method}`)
          },
          subscribe: async (
            args: { method: string },
            callbacks: { onResponse: (response: unknown) => void }
          ) => {
            if (args.method !== 'github.prForBranch') {
              throw new Error(`Unexpected subscription: ${args.method}`)
            }
            if (wslState === 'idle') {
              useAppStore.setState({
                wslHostStatuses: {
                  [ENV_ID]: {
                    environmentId: ENV_ID,
                    distro: 'Ubuntu',
                    state: 'ready',
                    detail: null
                  }
                }
              })
            }
            callbacks.onResponse({
              id: 'pr-1',
              ok: true,
              result: readPR(),
              _meta: { runtimeId: 'runtime-1' }
            })
            return { unsubscribe: () => {} }
          },
          cancelSubscription: async () => {}
        }
  })

  if (wslState) {
    const status = {
      runtimeId: 'runtime-1',
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      rendererGraphEpoch: 1,
      graphStatus: 'ready' as const,
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    }
    useAppStore.getState().setRuntimeEnvironmentStatus(ENV_ID, {
      status,
      checkedAt: FIXED_CHECKED_AT_MS,
      snapshot: {
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: FIXED_CHECKED_AT_MS,
        status,
        verification: 'verified',
        transport: 'ready'
      }
    })
  }
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WSL runtime repo for Refresh routing.
    repos: [repo as never],
    runtimeEnvironments: wslState
      ? [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only the WSL deployment kind read by isWslHostOffForForge.
          { id: ENV_ID, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } } as never
        ]
      : [],
    wslHostStatuses: wslState
      ? {
          [ENV_ID]: { environmentId: ENV_ID, distro: 'Ubuntu', state: wslState, detail: null }
        }
      : {},
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })

  const { settings } = useAppStore.getState()
  const prCacheKey = getGitHubPRCacheKey(
    repo.path,
    repo.id,
    BRANCH,
    settings,
    null,
    repo.executionHostId,
    true
  )
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    repo.path,
    BRANCH,
    settings,
    repo.id,
    null,
    repo.executionHostId,
    true
  )
  const groups = {
    workspace: {
      repo,
      branch: BRANCH,
      activeWorktreeId: null
    },
    eligibility: { hostedReviewCreation: null, hostedReviewCreateProvider: 'github' },
    review: {
      activeReview: unresolved ? null : { provider: 'github', number: PR.number },
      hostedReviewCacheKey,
      prCacheKey,
      prNumber: unresolved ? null : PR.number,
      linkedPR: null,
      fallbackGitHubPRNumber: unresolved ? null : PR.number
    },
    panel: { panelContextKey: 'ctx-wsl', panelContextKeyRef: { current: 'ctx-wsl' } },
    refreshState: {
      setIsRefreshing: () => {},
      refreshInFlightRef: { current: false },
      refreshRequestKeyRef: { current: null }
    },
    readTracking: {
      asyncResultKeyRef: { current: '' },
      pollIntervalRef: { current: 30_000 },
      prevChecksRef: { current: '' }
    },
    gitStatus: {},
    activeRead: { isCurrentAsyncResult: () => true },
    checksRead: {
      setChecks: () => {},
      setChecksError: () => {},
      setChecksLoading: () => {}
    },
    commentsRead: {
      commentsLoadingGenerationRef: { current: 0 },
      failCommentsRead: () => {},
      setComments: () => {},
      setCommentsLoading: () => {}
    },
    creation: { setEligibilityRefreshNonce: () => {} }
  }
  const hook = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(groups as unknown as ChecksPanelGroups)
  )
  return {
    hook,
    async click() {
      if (wslState === 'idle') {
        useAppStore.setState({
          wslHostStatuses: {
            [ENV_ID]: { environmentId: ENV_ID, distro: 'Ubuntu', state: 'idle', detail: null }
          }
        })
      }
      await act(async () => hook.result.current.handleRefresh())
    },
    result() {
      const state = useAppStore.getState()
      return {
        prReads,
        cardReads,
        card: state.hostedReviewCache[hostedReviewCacheKey]?.data,
        pr: state.prCache[prCacheKey]?.data
      }
    }
  }
}

// Guards #72410: only confirmed GitHub reads on running hosts can replace the card read.
it.each([
  ['local', 10, 0, 100, 0],
  ['ready', 10, 0, 100, 0],
  ['distro-stopped', 0, 10, 0, 100],
  ['idle', 10, 10, 100, 100],
  ['unresolved', 10, 10, 100, 100]
] as const)(
  'Refresh on %s preserves the review card within the provider read budget',
  async (scenario, prN, cardN, pr10N, card10N) => {
    const io = countIo()
    try {
      await expectIoAtScale(
        () => seedRefresh(scenario),
        async (fixture, size) => {
          for (let i = 0; i < size; i += 1) {
            await fixture.click()
          }
          const { prReads, cardReads, card, pr } = fixture.result()
          expect(card).toMatchObject({
            provider: scenario === 'unresolved' ? 'gitlab' : 'github',
            number: 7,
            title: `${cardN ? 'Card' : 'PR'} Read #${size}`,
            mergeable: 'UNKNOWN'
          })
          if (!cardN) {
            expect(pr?.title).toBe(`PR Read #${size}`)
          }
          expect([prReads, cardReads]).toEqual(size === 10 ? [prN, cardN] : [pr10N, card10N])
        },
        {
          io,
          n: 10,
          ceiling: (size) => ({ fs: 0, sql: 0, rpc: size === 10 ? prN + cardN : pr10N + card10N }),
          cleanup: ({ hook }) => hook.unmount()
        }
      )
    } finally {
      io.restore()
    }
  }
)
