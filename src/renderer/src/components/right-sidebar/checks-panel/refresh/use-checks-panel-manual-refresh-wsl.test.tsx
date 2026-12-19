// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { WslHostConnectionState } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { useChecksPanelManualRefresh } from './use-checks-panel-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

const ENV_ID = 'wsl-env'
const REPO = {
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

function seedWslHost(wslState: WslHostConnectionState, options?: { flipReadyOnPRRead?: boolean }) {
  const rpcMethods: string[] = []
  vi.stubGlobal('api', {
    gh: {},
    runtimeEnvironments: {
      call: async (args: { method: string }) => {
        rpcMethods.push(args.method)
        if (args.method === 'status.get') {
          return {
            id: 'status-1',
            ok: true,
            result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION, runtimeId: 'runtime-1' },
            _meta: { runtimeId: 'runtime-1' }
          }
        }
        if (args.method === 'hostedReview.forBranch') {
          return {
            id: 'review-1',
            ok: true,
            result: {
              review: {
                provider: 'github',
                number: PR.number,
                title: 'Card Read Title',
                state: 'open',
                url: PR.url,
                checksStatus: PR.checksStatus,
                updatedAt: PR.updatedAt,
                mergeable: PR.mergeable,
                headSha: PR.headSha
              },
              readOutcome: 'provider'
            },
            _meta: { runtimeId: 'runtime-1' }
          }
        }
        throw new Error(`Unexpected RPC call: ${args.method}`)
      },
      subscribe: async (
        args: { method: string },
        callbacks: { onResponse: (response: unknown) => void }
      ) => {
        rpcMethods.push(args.method)
        if (options?.flipReadyOnPRRead) {
          useAppStore.setState({
            wslHostStatuses: {
              [ENV_ID]: { environmentId: ENV_ID, distro: 'Ubuntu', state: 'ready', detail: null }
            }
          })
        }
        callbacks.onResponse({
          id: 'pr-1',
          ok: true,
          result: { kind: 'found', pr: { ...PR, title: 'PR Read Title' }, fetchedAt: 10 },
          _meta: { runtimeId: 'runtime-1' }
        })
        return { unsubscribe: () => {} }
      },
      cancelSubscription: async () => {}
    }
  })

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
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WSL runtime repo for Refresh routing.
    repos: [REPO as never],
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only the WSL deployment kind read by isWslHostOffForForge.
      { id: ENV_ID, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } } as never
    ],
    wslHostStatuses: {
      [ENV_ID]: { environmentId: ENV_ID, distro: 'Ubuntu', state: wslState, detail: null }
    },
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })

  const { settings } = useAppStore.getState()
  const prCacheKey = getGitHubPRCacheKey(
    REPO.path,
    REPO.id,
    BRANCH,
    settings,
    null,
    REPO.executionHostId,
    true
  )
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    REPO.path,
    BRANCH,
    settings,
    REPO.id,
    null,
    REPO.executionHostId,
    true
  )
  const store = useAppStore.getState()
  const model = {
    repo: REPO,
    branch: BRANCH,
    activeWorktreeId: null,
    activeReview: { provider: 'github', number: PR.number },
    hostedReviewCacheKey,
    prCacheKey,
    prNumber: PR.number,
    linkedPR: null,
    fallbackGitHubPRNumber: PR.number,
    panelContextKey: 'ctx-wsl',
    panelContextKeyRef: { current: 'ctx-wsl' },
    refreshInFlightRef: { current: false },
    refreshRequestKeyRef: { current: null },
    asyncResultKeyRef: { current: '' },
    pollIntervalRef: { current: 30_000 },
    prevChecksRef: { current: '' },
    fetchPRForBranch: store.fetchPRForBranch,
    fetchHostedReviewForBranch: store.fetchHostedReviewForBranch,
    expireGitHubPRRefreshState: store.expireGitHubPRRefreshState,
    fetchPRChecks: async () => [],
    fetchPRComments: async () => [],
    isCurrentAsyncResult: () => true,
    setIsRefreshing: () => {},
    setChecks: () => {},
    setChecksError: () => {},
    setChecksLoading: () => {},
    setComments: () => {},
    setCommentsLoading: () => {},
    setEligibilityRefreshNonce: () => {}
  }
  const hook = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(model as unknown as ChecksPanelManualRefreshInput)
  )
  return { rpcMethods, prCacheKey, hostedReviewCacheKey, hook }
}

it('stopped WSL host (distro-stopped) keeps the hostedReview.forBranch click read', async () => {
  const { rpcMethods, hostedReviewCacheKey, hook } = seedWslHost('distro-stopped')
  try {
    await act(async () => hook.result.current.handleRefresh())
    expect(rpcMethods.filter((method) => method === 'github.prForBranch')).toHaveLength(0)
    expect(rpcMethods.filter((method) => method === 'hostedReview.forBranch')).toHaveLength(1)
    expect(useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data).toMatchObject({
      provider: 'github',
      number: PR.number,
      title: 'Card Read Title'
    })
  } finally {
    hook.unmount()
  }
})

it('idle WSL host keeps the hostedReview.forBranch click read even if the host wakes mid-click', async () => {
  const { rpcMethods, hostedReviewCacheKey, hook } = seedWslHost('idle', {
    flipReadyOnPRRead: true
  })
  try {
    await act(async () => hook.result.current.handleRefresh())
    expect(rpcMethods.filter((method) => method === 'hostedReview.forBranch')).toHaveLength(1)
    expect(useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data).toMatchObject({
      provider: 'github',
      number: PR.number,
      title: 'Card Read Title'
    })
  } finally {
    hook.unmount()
  }
})

it('running WSL host (ready) reads GitHub once via github.prForBranch with zero hostedReview.forBranch calls', async () => {
  const { rpcMethods, prCacheKey, hostedReviewCacheKey, hook } = seedWslHost('ready')
  try {
    await act(async () => hook.result.current.handleRefresh())
    expect(rpcMethods.filter((method) => method === 'github.prForBranch')).toHaveLength(1)
    expect(rpcMethods.filter((method) => method === 'hostedReview.forBranch')).toHaveLength(0)
    expect(useAppStore.getState().prCache[prCacheKey]?.data).toMatchObject({
      title: 'PR Read Title'
    })
    expect(useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data).toMatchObject({
      provider: 'github',
      number: PR.number,
      title: 'PR Read Title'
    })
  } finally {
    hook.unmount()
  }
})
