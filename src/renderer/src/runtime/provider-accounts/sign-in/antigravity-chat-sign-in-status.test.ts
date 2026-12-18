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
  cancelAntigravityChatSignIn,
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
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)

  await startWaiting(remote, { hostOpenedBrowser: true })
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)

  await startWaiting(local, { hostOpenedBrowser: true, webClient: true })
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)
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

it('dismisses a prior failed flow immediately on retry, preserves retryIntent if Start fails, and re-enables display on the next flow', async () => {
  const host: RuntimeClientTarget = { kind: 'environment', environmentId: 'retry-host' }
  const release = observeAntigravityChatSignIn(host)
  const emit = (payload: Record<string, unknown>) =>
    streamHandlers.get('retry-host')?.onEvent({ runtimeId: 'rt-retry', ...payload })

  emit({
    revision: 1,
    auth: 'signedIn',
    flow: { flowId: 'flow-1', phase: 'failed', error: 'first error' }
  })

  // Starting Attempt 2 hides flow-1 immediately while Start RPC is in flight.
  let resolveStart!: (value: unknown) => void
  let rejectStart!: (reason: unknown) => void
  callMock.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        resolveStart = resolve
        rejectStart = reject
      })
  )
  const attempt2 = startAntigravityChatSignIn(host, 'changeAccount')
  expect(readAntigravityChatSignIn(host).flow).toBeNull()
  expect(readAntigravityChatSignIn(host).error).toBeNull()

  // If Start fails, flow-1 stays hidden, the Start error shows, and retryIntent stays changeAccount.
  rejectStart(new Error('Could not save current account'))
  await attempt2
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    flow: null,
    error: 'Could not save current account',
    retryIntent: 'changeAccount'
  })

  // Clearing flow-1 to null on the host must not erase the local Start error.
  emit({ revision: 2, auth: 'signedIn', flow: null })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    flow: null,
    error: 'Could not save current account',
    retryIntent: 'changeAccount'
  })

  // Attempt 3 succeeds in starting and fails with the same error text: dismissal has lapsed so it shows.
  callMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveStart = resolve
      })
  )
  const attempt3 = startAntigravityChatSignIn(host, 'changeAccount')
  resolveStart({
    result: {
      flowId: 'flow-2',
      status: {
        revision: 3,
        auth: 'signedIn',
        flow: { flowId: 'flow-2', phase: 'starting', intent: 'changeAccount' }
      }
    },
    _meta: { runtimeId: 'rt-retry' }
  })
  await attempt3
  emit({
    revision: 3,
    auth: 'signedIn',
    flow: { flowId: 'flow-2', phase: 'starting', intent: 'changeAccount' }
  })
  emit({
    revision: 4,
    auth: 'signedIn',
    flow: { flowId: 'flow-2', phase: 'failed', error: 'first error' }
  })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-2', phase: 'failed', error: 'first error' }
  })

  // A verification-required flow stays mounted on retry so Start failures render its retryError and link.
  emit({
    revision: 5,
    auth: 'signedIn',
    flow: {
      flowId: 'flow-verify',
      phase: 'failed',
      error: 'verify your account',
      verificationRequired: true,
      verificationUrl: 'https://accounts.google.com/v3/signin/confirmidentifier'
    }
  })
  callMock.mockRejectedValueOnce(new Error('start blocked'))
  await startAntigravityChatSignIn(host, 'signIn')
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'start blocked',
    flow: { flowId: 'flow-verify', verificationRequired: true }
  })
  release()
})

it('clears a Start error on a new host flow and drops Cancel errors once their flow settles', async () => {
  const host: RuntimeClientTarget = { kind: 'environment', environmentId: 'cancel-host' }
  const release = observeAntigravityChatSignIn(host)
  const emit = (payload: Record<string, unknown>) =>
    streamHandlers.get('cancel-host')?.onEvent({ runtimeId: 'rt-cancel', ...payload })

  emit({ revision: 1, auth: 'signedIn', flow: null })
  callMock.mockRejectedValueOnce(new Error('start failed'))
  await startAntigravityChatSignIn(host, 'signIn')
  expect(readAntigravityChatSignIn(host).error).toBe('start failed')

  // A new non-null flow from the host clears the stale local Start error.
  emit({
    revision: 2,
    auth: 'signedIn',
    flow: { flowId: 'flow-1', phase: 'waiting', url: URL }
  })
  expect(readAntigravityChatSignIn(host).error).toBeNull()

  // A Cancel error recorded while running clears as soon as flow-1 settles with its real error.
  callMock.mockRejectedValueOnce(new Error('cancel rpc timed out'))
  await cancelAntigravityChatSignIn(host)
  expect(readAntigravityChatSignIn(host).error).toBe('cancel rpc timed out')
  emit({
    revision: 3,
    auth: 'signedIn',
    flow: { flowId: 'flow-1', phase: 'failed', error: 'token exchange failed' }
  })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-1', phase: 'failed', error: 'token exchange failed' }
  })

  // A late Cancel rejection after flow-2 already settled is ignored.
  emit({
    revision: 4,
    auth: 'signedIn',
    flow: { flowId: 'flow-2', phase: 'waiting', url: URL }
  })
  let rejectCancel!: (reason: unknown) => void
  callMock.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectCancel = reject
      })
  )
  const cancelling = cancelAntigravityChatSignIn(host)
  emit({
    revision: 5,
    auth: 'signedIn',
    flow: { flowId: 'flow-2', phase: 'failed', error: 'dial tcp: reset' }
  })
  rejectCancel(new Error('This sign-in is no longer active in this client.'))
  await cancelling
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-2', phase: 'failed', error: 'dial tcp: reset' }
  })

  // A Cancel error while attempt.receipt is ahead of the stream is kept until that flow settles.
  callMock.mockResolvedValueOnce({
    result: {
      flowId: 'flow-3',
      status: {
        revision: 6,
        auth: 'signedIn',
        flow: { flowId: 'flow-3', phase: 'starting', intent: 'changeAccount' }
      }
    },
    _meta: { runtimeId: 'rt-cancel' }
  })
  await startAntigravityChatSignIn(host, 'changeAccount')
  callMock.mockRejectedValueOnce(new Error('cancel transport failed'))
  await cancelAntigravityChatSignIn(host)
  expect(readAntigravityChatSignIn(host).error).toBe('cancel transport failed')
  emit({
    revision: 7,
    auth: 'signedIn',
    flow: { flowId: 'flow-3', phase: 'failed', error: 'network reset' }
  })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-3', phase: 'failed', error: 'network reset' }
  })
  release()
})

it('retains a Start failure recorded before the first status snapshot when that snapshot reports an old flow', async () => {
  const host: RuntimeClientTarget = { kind: 'environment', environmentId: 'cold-start-host' }
  const release = observeAntigravityChatSignIn(host)
  const emit = (payload: Record<string, unknown>) =>
    streamHandlers.get('cold-start-host')?.onEvent({ runtimeId: 'rt-cold', ...payload })

  callMock.mockRejectedValueOnce(new Error('The last Antigravity sign-in is still stopping.'))
  await startAntigravityChatSignIn(host, 'changeAccount')
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'The last Antigravity sign-in is still stopping.',
    retryIntent: 'changeAccount'
  })

  // First snapshot arrives carrying the previous flow: keep the Start rejection and retryIntent.
  emit({
    revision: 1,
    auth: 'signedIn',
    flow: { flowId: 'old-flow', phase: 'failed', error: 'previous error' }
  })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'The last Antigravity sign-in is still stopping.',
    retryIntent: 'changeAccount'
  })

  // A subsequent genuinely newer flow clears the latched Start rejection.
  emit({
    revision: 2,
    auth: 'signedIn',
    flow: { flowId: 'new-flow', phase: 'starting', intent: 'signIn' }
  })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'new-flow', phase: 'starting' }
  })
  release()
})
