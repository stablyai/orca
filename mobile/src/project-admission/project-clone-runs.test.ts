import { expect, it } from 'vitest'
import {
  RepositoryCloneCancelled,
  RepositoryCloneOperations
} from '../../../src/main/runtime/repositories/repository-clone-operations'
import {
  RepoCloneCancel,
  RepoCloneCancellable
} from '../../../src/shared/rpc-contract/projects/repo-params'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { ProjectCloneRuns } from './project-clone-runs'

it('cancels the original host operation after disconnect and a reopened clone flow', async () => {
  const server = new RepositoryCloneOperations()
  const clones = new ProjectCloneRuns()
  const scope = 'new-workspace:phone-pairing'
  let stopped = false
  const firstClient = {
    ...createFakeRpcClient(),
    async sendRequest(method: string, params?: unknown) {
      if (method !== 'repo.cloneCancellable') {
        throw new Error('The original connection is down')
      }
      const { operationId } = RepoCloneCancellable.parse(params)
      const running = server.run(
        'phone',
        operationId,
        ({ signal }) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                stopped = true
                reject(new RepositoryCloneCancelled())
              },
              { once: true }
            )
          })
      )
      void running.catch(() => {})
      throw markRpcDeliveryUnknown(new Error('Connection lost'))
    }
  }
  const oldHost = { key: 'paired', label: 'Laptop', client: firstClient, supportsCloneCancel: true }
  const closeDrawer = clones.subscribe(() => {})
  await clones.start(scope, oldHost, 'project', {
    url: 'https://example.invalid/project.git',
    destination: '/projects'
  })
  closeDrawer()

  const reconnected = {
    ...oldHost,
    client: {
      ...createFakeRpcClient(),
      async sendRequest(method: string, params?: unknown) {
        expect(method).toBe('repo.cloneCancel')
        const { operationId } = RepoCloneCancel.parse(params)
        const outcome = await server.cancelWithOutcome('phone', operationId)
        return rpcSuccess('cancel', { outcome, cancelled: outcome === 'cancelled' })
      }
    }
  }
  const closeReopenedDrawer = clones.subscribe(() => {})
  try {
    expect(clones.get('new-workspace:other-pairing')).toBeNull()
    expect(clones.get(scope)?.job).toMatchObject({ status: 'lost', canCancel: true })
    await clones.cancel(scope, [
      { ...oldHost, key: 'another-computer', label: 'Other computer' },
      reconnected
    ])
    expect(clones.get(scope)).toBeNull()
    expect(stopped).toBe(true)
  } finally {
    closeReopenedDrawer()
  }
})
