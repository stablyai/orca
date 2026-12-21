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

function deferCall() {
  let resolve!: (value: unknown) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  callMock.mockReturnValueOnce(promise)
  return { resolve, reject }
}

function observeHost(environmentId: string) {
  const host: RuntimeClientTarget = { kind: 'environment', environmentId }
  const release = observeAntigravityChatSignIn(host)
  const emit = (revision: number, flow: Record<string, unknown> | null, auth = 'signedIn') =>
    streamHandlers.get(environmentId)?.onEvent({
      runtimeId: `rt-${environmentId}`,
      revision,
      auth,
      flow
    })
  return { host, emit, release }
}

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
  const { host, emit, release } = observeHost('retry-host')

  emit(1, { flowId: 'flow-1', phase: 'failed', error: 'first error' })

  // Starting Attempt 2 hides flow-1 immediately while Start RPC is in flight.
  const d2 = deferCall()
  const attempt2 = startAntigravityChatSignIn(host, 'changeAccount')
  expect(readAntigravityChatSignIn(host).flow).toBeNull()
  expect(readAntigravityChatSignIn(host).error).toBeNull()

  // If Start fails, flow-1 stays hidden, the Start error shows, and retryIntent stays changeAccount.
  d2.reject(new Error('Could not save current account'))
  await attempt2
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    flow: null,
    error: 'Could not save current account',
    retryIntent: 'changeAccount'
  })

  // Clearing flow-1 to null on the host must not erase the local Start error.
  emit(2, null)
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    flow: null,
    error: 'Could not save current account',
    retryIntent: 'changeAccount'
  })

  // Attempt 3 succeeds in starting and fails with the same error text: dismissal has lapsed so it shows.
  const d3 = deferCall()
  const attempt3 = startAntigravityChatSignIn(host, 'changeAccount')
  const flow2Starting = { flowId: 'flow-2', phase: 'starting', intent: 'changeAccount' }
  d3.resolve({
    result: { flowId: 'flow-2', status: { revision: 3, auth: 'signedIn', flow: flow2Starting } },
    _meta: { runtimeId: 'rt-retry-host' }
  })
  await attempt3
  emit(3, flow2Starting)
  emit(4, { flowId: 'flow-2', phase: 'failed', error: 'first error' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-2', phase: 'failed', error: 'first error' }
  })

  // A verification-required flow stays mounted on retry so Start failures render its retryError and link.
  emit(5, {
    flowId: 'flow-verify',
    phase: 'failed',
    error: 'verify your account',
    verificationRequired: true,
    verificationUrl: 'https://accounts.google.com/v3/signin/confirmidentifier'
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
  const { host, emit, release } = observeHost('cancel-host')

  emit(1, null)
  callMock.mockRejectedValueOnce(new Error('start failed'))
  await startAntigravityChatSignIn(host, 'signIn')
  expect(readAntigravityChatSignIn(host).error).toBe('start failed')

  // A new non-null flow from the host clears the stale local Start error.
  emit(2, { flowId: 'flow-1', phase: 'waiting', url: URL })
  expect(readAntigravityChatSignIn(host).error).toBeNull()

  // A Cancel error recorded while running clears as soon as flow-1 settles with its real error.
  callMock.mockRejectedValueOnce(new Error('cancel rpc timed out'))
  await cancelAntigravityChatSignIn(host)
  expect(readAntigravityChatSignIn(host).error).toBe('cancel rpc timed out')
  emit(3, { flowId: 'flow-1', phase: 'failed', error: 'token exchange failed' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-1', phase: 'failed', error: 'token exchange failed' }
  })

  // A late Cancel rejection after flow-2 already settled is ignored.
  emit(4, { flowId: 'flow-2', phase: 'waiting', url: URL })
  const cancelCall = deferCall()
  const cancelling = cancelAntigravityChatSignIn(host)
  emit(5, { flowId: 'flow-2', phase: 'failed', error: 'dial tcp: reset' })
  cancelCall.reject(new Error('This sign-in is no longer active in this client.'))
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
    _meta: { runtimeId: 'rt-cancel-host' }
  })
  await startAntigravityChatSignIn(host, 'changeAccount')
  callMock.mockRejectedValueOnce(new Error('cancel transport failed'))
  await cancelAntigravityChatSignIn(host)
  expect(readAntigravityChatSignIn(host).error).toBe('cancel transport failed')
  emit(7, { flowId: 'flow-3', phase: 'failed', error: 'network reset' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-3', phase: 'failed', error: 'network reset' }
  })
  release()
})

it('reconciles cold-start, overlapping, and other-client Start rejections without losing retryIntent', async () => {
  const { host, emit, release } = observeHost('cold-start-host')

  callMock.mockRejectedValueOnce(new Error('The last Antigravity sign-in is still stopping.'))
  await startAntigravityChatSignIn(host, 'changeAccount')
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'The last Antigravity sign-in is still stopping.',
    retryIntent: 'changeAccount'
  })

  // First snapshot carrying an old flow latches without clearing the Start rejection or retryIntent.
  emit(1, { flowId: 'old-flow', phase: 'failed', intent: 'signIn', error: 'previous error' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'The last Antigravity sign-in is still stopping.',
    retryIntent: 'changeAccount'
  })

  // A subsequent genuinely newer flow clears the latched Start rejection.
  emit(2, { flowId: 'new-flow', phase: 'starting', intent: 'signIn' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'new-flow', phase: 'starting' }
  })

  // A rejected plain sign-in overlapping an observed changeAccount flow must not downgrade retryIntent.
  const plainCall = deferCall()
  const plainAttempt = startAntigravityChatSignIn(host, 'signIn')
  emit(3, { flowId: 'add-flow', phase: 'failed', intent: 'changeAccount', error: 'stopping' })
  plainCall.reject(new Error('The last Antigravity sign-in is still stopping.'))
  await plainAttempt
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    flow: { flowId: 'add-flow', intent: 'changeAccount' },
    retryIntent: 'changeAccount'
  })

  // Overlapping Start rejection after a superseding running flow must not mask its later outcome.
  const overlapCall = deferCall()
  const overlapAttempt = startAntigravityChatSignIn(host, 'signIn')
  emit(4, { flowId: 'live-flow', phase: 'starting', intent: 'changeAccount' })
  overlapCall.reject(new Error('stale transport error'))
  await overlapAttempt
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'live-flow', phase: 'starting', intent: 'changeAccount' }
  })
  emit(5, { flowId: 'live-flow', phase: 'failed', error: 'invalid_grant' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'live-flow', phase: 'failed', error: 'invalid_grant' }
  })

  // Another client's running flow (flowId: null) clears a Start rejection once it settles.
  emit(6, { flowId: null, phase: 'waiting' }, 'signedOut')
  callMock.mockRejectedValueOnce(new Error('Antigravity sign-in is already in progress.'))
  await startAntigravityChatSignIn(host, 'signIn')
  expect(readAntigravityChatSignIn(host).error).toBe('Antigravity sign-in is already in progress.')
  emit(7, { flowId: null, phase: 'signedIn' })
  expect(readAntigravityChatSignIn(host).error).toBeNull()

  // Start rejections while signed in or after external logout preserve the caller's retryIntent.
  emit(8, { flowId: 'signed-in-flow', phase: 'signedIn', intent: 'signIn' })
  callMock.mockRejectedValueOnce(new Error('Could not save current account'))
  await startAntigravityChatSignIn(host, 'changeAccount')
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'Could not save current account',
    retryIntent: 'changeAccount'
  })

  emit(9, { flowId: 'added-flow', phase: 'signedIn', intent: 'changeAccount' }, 'signedOut')
  callMock.mockRejectedValueOnce(new Error('network unavailable'))
  await startAntigravityChatSignIn(host, 'signIn')
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: 'network unavailable',
    retryIntent: 'signIn'
  })
  release()
})

it('handles cold-start Start rejections across owned running flows and historical settled snapshots', async () => {
  const lost = observeHost('lost-reply-host')
  callMock.mockRejectedValueOnce(new Error('socket closed'))
  await startAntigravityChatSignIn(lost.host, 'signIn')
  expect(readAntigravityChatSignIn(lost.host).error).toBe('socket closed')

  lost.emit(
    1,
    { flowId: 'created-flow', phase: 'waiting', url: URL, intent: 'signIn' },
    'signedOut'
  )
  expect(readAntigravityChatSignIn(lost.host)).toMatchObject({
    error: null,
    flow: { flowId: 'created-flow', phase: 'waiting' }
  })
  lost.emit(
    2,
    { flowId: 'created-flow', phase: 'failed', error: 'token exchange failed' },
    'signedOut'
  )
  expect(readAntigravityChatSignIn(lost.host)).toMatchObject({
    error: null,
    flow: { flowId: 'created-flow', phase: 'failed', error: 'token exchange failed' }
  })
  lost.release()

  const cold = observeHost('cold-settled-host')
  const coldCall = deferCall()
  const coldAttempt = startAntigravityChatSignIn(cold.host, 'changeAccount')
  cold.emit(1, { flowId: 'prior-flow', phase: 'signedIn', intent: 'signIn' })
  coldCall.reject(new Error('Could not save current account'))
  await coldAttempt
  expect(readAntigravityChatSignIn(cold.host)).toMatchObject({
    error: 'Could not save current account',
    retryIntent: 'changeAccount'
  })

  // A receipt ahead of the stream must not cause a second Start's rejection to be dropped as superseded.
  callMock.mockResolvedValueOnce({
    result: {
      flowId: 'receipt-flow',
      status: {
        revision: 2,
        auth: 'signedIn',
        flow: { flowId: 'receipt-flow', phase: 'starting', intent: 'changeAccount' }
      }
    },
    _meta: { runtimeId: 'rt-cold-settled-host' }
  })
  await startAntigravityChatSignIn(cold.host, 'changeAccount')
  callMock.mockRejectedValueOnce(new Error('socket closed on second start'))
  await startAntigravityChatSignIn(cold.host, 'changeAccount')
  expect(readAntigravityChatSignIn(cold.host).error).toBe('socket closed on second start')
  cold.release()
})

it('forwards accountId on targeted reauth, preserves active target on competing rejection, and retires on replacement', async () => {
  const { host, emit, release } = observeHost('reauth-target-host')
  emit(1, null, 'signedOut')
  const oldMsg = 'Update agy to 1.5.16+ to sign in (found 1.5.14).'
  callMock.mockRejectedValueOnce(new Error(oldMsg))
  await startAntigravityChatSignIn(host, 'signIn', { accountId: 'acc-1' })
  expect(callMock).toHaveBeenLastCalledWith(host, 'Start', { intent: 'signIn', accountId: 'acc-1' })
  expect(readAntigravityChatSignIn(host)).toMatchObject({ error: oldMsg, targetAccountId: 'acc-1' })
  const startOk = (flowId: string, revision: number) => ({
    result: {
      flowId,
      status: { revision, auth: 'signedOut', flow: { flowId, phase: 'starting', intent: 'signIn' } }
    },
    _meta: { runtimeId: 'rt-reauth-target-host' }
  })
  callMock.mockResolvedValueOnce(startOk('flow-a', 2))
  await startAntigravityChatSignIn(host, 'signIn', { openBrowser: false, accountId: 'acc-a' })
  emit(3, { flowId: 'flow-a', phase: 'waiting', url: URL, intent: 'signIn' }, 'signedOut')
  callMock.mockRejectedValueOnce(new Error('Another Antigravity sign-in is in progress.'))
  await startAntigravityChatSignIn(host, 'signIn', { accountId: 'acc-b' })
  expect(readAntigravityChatSignIn(host).targetAccountId).toBe('acc-a')
  const fail = (flowId: string | null, error: string) => ({
    flowId,
    phase: 'failed' as const,
    error,
    intent: 'signIn' as const
  })
  emit(4, fail('flow-a', 'oauth denied'), 'signedOut')
  expect(readAntigravityChatSignIn(host)).toMatchObject({
    error: null,
    flow: { flowId: 'flow-a', phase: 'failed', error: 'oauth denied' },
    targetAccountId: 'acc-a'
  })
  emit(5, { flowId: null, phase: 'starting', intent: 'signIn' }, 'signedOut')
  expect(readAntigravityChatSignIn(host).targetAccountId).toBeNull()
  emit(6, fail(null, 'other error'), 'signedOut')
  expect(readAntigravityChatSignIn(host).targetAccountId).toBeNull()
  callMock.mockResolvedValueOnce(startOk('flow-b', 7))
  await startAntigravityChatSignIn(host, 'signIn', { accountId: 'acc-b' })
  expect(readAntigravityChatSignIn(host).targetAccountId).toBe('acc-b')
  const restarted = { runtimeId: 'rt-restarted', revision: 8, auth: 'signedOut' as const }
  streamHandlers.get('reauth-target-host')?.onEvent({ ...restarted, flow: fail('flow-b', 'r') })
  expect(readAntigravityChatSignIn(host).targetAccountId).toBeNull()
  release()
})
