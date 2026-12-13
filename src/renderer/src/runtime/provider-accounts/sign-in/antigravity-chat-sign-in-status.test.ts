import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const URL = 'https://accounts.google.com/o/oauth2/auth?state=s'
const callMock = vi.hoisted(() => vi.fn())
const streamHandlers = vi.hoisted(() => new Map<string, { onEvent: (result: unknown) => void }>())

vi.mock('./runtime-antigravity-accounts-client', () => ({
  callAntigravityChatSignIn: callMock,
  subscribeAntigravityChatSignIn: (
    owner: RuntimeClientTarget,
    handlers: { onEvent: (result: unknown) => void }
  ) => {
    const key = owner.kind === 'local' ? '' : owner.environmentId
    streamHandlers.set(key, handlers)
    return Promise.resolve({
      unsubscribe: () => {
        if (streamHandlers.get(key) === handlers) {
          streamHandlers.delete(key)
        }
      }
    })
  }
}))

import {
  observeAntigravityChatSignIn,
  readAntigravityChatAuthVersion,
  readAntigravityChatCatalogVersion,
  readAntigravityChatSignIn,
  startAntigravityChatSignIn
} from './antigravity-chat-sign-in-status'
import {
  readHostModelCatalogSnapshot,
  recordHostModelCatalogSnapshot,
  resetHostModelCatalogSnapshotsForTests
} from '../../native-chat/model-catalogs/host-model-catalog-snapshots'
import { SYSTEM_DEFAULT_BROWSER_ID } from '../../../../../shared/shell/opening/external-browser-types'

const openUrl = vi.fn<() => Promise<void>>()
let seq = 0

async function startWaiting(
  owner: RuntimeClientTarget,
  { hostOpenedBrowser, webClient }: { hostOpenedBrowser?: true; webClient?: true } = {}
) {
  openUrl.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('window', { __ORCA_WEB_CLIENT__: webClient, api: { shell: { openUrl } } })
  const flowId = `flow-${++seq}`
  const flow = { flowId, phase: 'waiting', url: URL, hostOpenedBrowser }
  callMock.mockResolvedValueOnce({
    result: { flowId, status: { revision: seq, auth: 'signedOut', flow } },
    _meta: { runtimeId: 'rt-1' }
  })
  const release = observeAntigravityChatSignIn(owner)
  await startAntigravityChatSignIn(owner, 'signIn')
  const url = readAntigravityChatSignIn(owner).flow?.url
  release()
  return url
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetHostModelCatalogSnapshotsForTests()
})

it('skips shell.openUrl only on local desktop when the host opened the browser', async () => {
  const local: RuntimeClientTarget = { kind: 'local' }
  const remote: RuntimeClientTarget = { kind: 'environment', environmentId: 'paired-mac' }

  expect(await startWaiting(local, { hostOpenedBrowser: true })).toBe(URL)
  expect(openUrl).not.toHaveBeenCalled()

  await startWaiting(local)
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL, SYSTEM_DEFAULT_BROWSER_ID)

  await startWaiting(remote, { hostOpenedBrowser: true })
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL, SYSTEM_DEFAULT_BROWSER_ID)

  await startWaiting(local, { hostOpenedBrowser: true, webClient: true })
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL, SYSTEM_DEFAULT_BROWSER_ID)
})

it('bumps authVersion and forgets cached Antigravity catalogs on settled sign-in or auth change only', async () => {
  const remote: RuntimeClientTarget = { kind: 'environment', environmentId: 'omarchy-host' }
  const release = observeAntigravityChatSignIn(remote)
  const emit = (payload: Record<string, unknown>) =>
    streamHandlers.get('omarchy-host')?.onEvent({ runtimeId: 'rt-omarchy', ...payload })
  recordHostModelCatalogSnapshot(remote, 'antigravity', '', {
    origin: 'probe',
    fetchedAt: 1,
    models: [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High', isDefault: true, efforts: [] }
    ]
  })

  // Baseline signed-out snapshot and in-flight/failed sign-in phases bump neither version.
  emit({ revision: 1, auth: 'signedOut', flow: null })
  const baseline = readAntigravityChatAuthVersion(remote)
  const catalogBaseline = readAntigravityChatCatalogVersion(remote)
  emit({ revision: 2, auth: 'signedOut', flow: { flowId: 'f1', phase: 'starting' } })
  emit({ revision: 3, auth: 'signedOut', flow: { flowId: 'f1', phase: 'waiting', url: URL } })
  emit({ revision: 4, auth: 'signedOut', flow: { flowId: 'f1', phase: 'verifying' } })
  emit({ revision: 5, auth: 'signedOut', flow: { flowId: 'f1', phase: 'failed', error: 'bad' } })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline)
  expect(
    readHostModelCatalogSnapshot(remote, 'antigravity', {
      worktree: '',
      newLaunch: true,
      seedsModel: false
    })
  ).toBeDefined()

  // Unverified signedOut -> unknown re-probes catalogs without advancing authVersion.
  emit({ revision: 6, auth: 'unknown', flow: { flowId: 'f1', phase: 'failed', error: 'bad' } })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline + 1)
  expect(
    readHostModelCatalogSnapshot(remote, 'antigravity', {
      worktree: '',
      newLaunch: true,
      seedsModel: false
    })
  ).toBeUndefined()

  // Settled sign-in bumps authVersion and drops any cached snapshot.
  recordHostModelCatalogSnapshot(remote, 'antigravity', '', {
    origin: 'probe',
    fetchedAt: 2,
    models: [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High', isDefault: true, efforts: [] }
    ]
  })
  emit({ revision: 7, auth: 'signedIn', flow: { flowId: 'f2', phase: 'signedIn' } })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline + 1)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline + 2)
  expect(
    readHostModelCatalogSnapshot(remote, 'antigravity', {
      worktree: '',
      newLaunch: true,
      seedsModel: false
    })
  ).toBeUndefined()

  // A subsequent auth-method or account switch (new revision with unchanged settled flow) bumps again.
  emit({ revision: 8, auth: 'signedIn', flow: { flowId: 'f2', phase: 'signedIn' } })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline + 2)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline + 3)

  // Explicit invalidations (e.g. API-key clear or external logout) re-probe catalogs without bumping authVersion.
  emit({
    revision: 9,
    auth: 'signedIn',
    flow: { flowId: 'f2', phase: 'signedIn' },
    invalidation: 1
  })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline + 2)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline + 4)

  // Dropping from signedIn to unverified unknown (e.g. older host logout) also keeps authVersion unchanged.
  emit({
    revision: 10,
    auth: 'unknown',
    flow: { flowId: 'f2', phase: 'signedIn' },
    invalidation: 1
  })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline + 2)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline + 5)

  // An invalidation mid-flow must not swallow the settled sign-in that finishes the flow.
  emit({
    revision: 11,
    auth: 'unknown',
    flow: { flowId: 'f3', phase: 'waiting', url: URL },
    invalidation: 2
  })
  emit({
    revision: 12,
    auth: 'signedIn',
    flow: { flowId: 'f3', phase: 'signedIn' },
    invalidation: 2
  })
  expect(readAntigravityChatAuthVersion(remote)).toBe(baseline + 3)
  expect(readAntigravityChatCatalogVersion(remote)).toBe(catalogBaseline + 6)
  release()
})
