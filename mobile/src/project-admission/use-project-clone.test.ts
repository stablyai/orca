import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { useProjectClone } from './use-project-clone'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'

type CloneApi = ReturnType<typeof useProjectClone<undefined>>
let cloneApi: CloneApi | null = null
let renderer: ReactTestRenderer | null = null

function Harness() {
  cloneApi = useProjectClone(() => {})
  return null
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  cloneApi = null
})

it('preserves operationId and allows cancelling after an ambiguous clone RPC timeout', async () => {
  const client: FakeRpcClient = createFakeRpcClient()
  const host: ProjectAdmissionHost = {
    key: 'paired',
    client,
    label: 'Mac',
    supportsCloneCancel: true
  }

  await act(async () => {
    renderer = create(createElement(Harness))
  })

  let startPromise: Promise<void> | undefined
  act(() => {
    startPromise = cloneApi!.start(
      host,
      'repo',
      { url: 'https://example.invalid/repo.git', destination: '/tmp' },
      undefined,
      1
    )
  })

  expect(client.requests).toHaveLength(1)
  const cloneRequest = client.requests[0]!
  expect(cloneRequest.method).toBe('repo.cloneCancellable')
  const params = cloneRequest.args[1]
  const operationId =
    typeof params === 'object' &&
    params !== null &&
    'operationId' in params &&
    typeof params.operationId === 'string'
      ? params.operationId
      : undefined
  expect(operationId).toBeTruthy()

  await act(async () => {
    cloneRequest.reject(
      markRpcDeliveryUnknown(new Error('Request timed out: repo.cloneCancellable'))
    )
    await startPromise
  })

  expect(cloneApi!.job).toEqual({ status: 'lost', name: 'repo', canCancel: true })

  let cancelPromise: Promise<void> | undefined
  act(() => {
    cancelPromise = cloneApi!.cancel()
  })

  expect(client.requests).toHaveLength(2)
  const cancelRequest = client.requests[1]!
  expect(cancelRequest.method).toBe('repo.cloneCancel')
  expect(cancelRequest.args[1]).toEqual({ operationId })

  await act(async () => {
    cancelRequest.resolve({
      id: 'rpc-cancel',
      ok: true,
      result: { cancelled: false, outcome: 'unconfirmed' },
      _meta: { runtimeId: 'r1' }
    })
    await cancelPromise
  })

  expect(cloneApi!.cancelUnconfirmed).toBe(true)
  expect(cloneApi!.job).toEqual({ status: 'lost', name: 'repo', canCancel: true })

  act(() => {
    cancelPromise = cloneApi!.cancel()
  })
  expect(client.requests).toHaveLength(3)
  const retryCancel = client.requests[2]!
  expect(retryCancel.method).toBe('repo.cloneCancel')
  expect(retryCancel.args[1]).toEqual({ operationId })

  await act(async () => {
    retryCancel.resolve({
      id: 'rpc-cancel-2',
      ok: true,
      result: { cancelled: false, outcome: 'finished' },
      _meta: { runtimeId: 'r1' }
    })
    await cancelPromise
  })

  expect(cloneApi!.job).toEqual({ status: 'idle' })
  expect(cloneApi!.cancelUnconfirmed).toBe(false)
})

it('returns to idle instead of lost when Cancel observed finished before an ambiguous clone RPC timeout', async () => {
  const client: FakeRpcClient = createFakeRpcClient()
  const host: ProjectAdmissionHost = {
    key: 'paired',
    client,
    label: 'Mac',
    supportsCloneCancel: true
  }

  await act(async () => {
    renderer = create(createElement(Harness))
  })

  let startPromise: Promise<void> | undefined
  act(() => {
    startPromise = cloneApi!.start(
      host,
      'repo',
      { url: 'https://example.invalid/repo.git', destination: '/tmp' },
      undefined,
      1
    )
  })

  const cloneRequest = client.requests[0]!
  let cancelPromise: Promise<void> | undefined
  act(() => {
    cancelPromise = cloneApi!.cancel()
  })

  const cancelRequest = client.requests[1]!
  expect(cancelRequest.method).toBe('repo.cloneCancel')
  await act(async () => {
    cancelRequest.resolve({
      id: 'rpc-cancel-finished',
      ok: true,
      result: { cancelled: false, outcome: 'finished' },
      _meta: { runtimeId: 'r1' }
    })
    await cancelPromise
  })

  // Clone RPC still in flight so a late repo reply can land; if it instead times out, return to idle.
  expect(cloneApi!.job.status).toBe('cloning')
  await act(async () => {
    cloneRequest.reject(
      markRpcDeliveryUnknown(new Error('Request timed out: repo.cloneCancellable'))
    )
    await startPromise
  })

  expect(cloneApi!.job).toEqual({ status: 'idle' })
})
