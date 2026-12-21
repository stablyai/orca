import { expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { harness } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { PREFLIGHT_METHODS } from './preflight'

function notes(host: ExecutionHostId, folderPath: string) {
  return storeFolderWorkspace({
    id: 'notes',
    projectGroupId: 'group',
    folderPath,
    executionHostId: host
  })
}

it('reads a mirrored folder only from its owner, even when the caller has the same folder ID', async () => {
  const folders = [notes('local', '/restricted')]
  const owner = new OrcaRuntimeService(
    partialRuntimeStore({
      getFolderWorkspaces: () => folders,
      getSettings: () => ({ agentCmdOverrides: { codex: 'node' } })
    })
  )
  const { service } = harness('codex')
  vi.spyOn(owner, 'structuredAgentModelCatalog').mockResolvedValue(service)
  const peer = new RpcDispatcher({ runtime: owner, methods: PREFLIGHT_METHODS })
  const caller = new OrcaRuntimeService(
    partialRuntimeStore({
      getFolderWorkspaces: () => [
        notes('local', '/project-a'),
        notes('runtime:peer', '/restricted')
      ]
    }),
    undefined,
    {
      orchestrationEnvironmentTransport: {
        resolve: () => ({
          environmentId: 'peer',
          name: 'Peer',
          peerFingerprint: 'peer',
          pairingRevision: 1
        }),
        call: (_server, method, params) =>
          peer.dispatch({ id: 'forwarded', authToken: 'test', method, params })
      }
    }
  )
  const dispatcher = new RpcDispatcher({ runtime: caller, methods: PREFLIGHT_METHODS })
  const read = () =>
    dispatcher.dispatch({
      id: 'models',
      authToken: 'test',
      method: 'preflight.agentModels',
      params: { agent: 'codex', worktreeId: 'folder:notes', worktreeHostId: 'runtime:peer' }
    })

  expect(await read()).toMatchObject({
    ok: true,
    result: { origin: 'probe', models: [{ id: 'local-only' }] }
  })
  folders.splice(0, 1, notes('runtime:elsewhere', '/restricted'))
  expect(await read()).toMatchObject({ ok: false, error: { code: 'selector_not_found' } })
})

it('forwards relist and requestId to the owner and returns its refresh proof unchanged', async () => {
  const folders = [notes('local', '/restricted')]
  const owner = new OrcaRuntimeService(
    partialRuntimeStore({
      getFolderWorkspaces: () => folders,
      getSettings: () => ({ agentCmdOverrides: { codex: 'node' } })
    })
  )
  const { service } = harness('codex')
  const ownerRead = vi.spyOn(service, 'read')
  vi.spyOn(owner, 'structuredAgentModelCatalog').mockResolvedValue(service)
  const peer = new RpcDispatcher({ runtime: owner, methods: PREFLIGHT_METHODS })
  const forwarded: unknown[] = []
  const caller = new OrcaRuntimeService(
    partialRuntimeStore({
      getFolderWorkspaces: () => [notes('runtime:peer', '/restricted')]
    }),
    undefined,
    {
      orchestrationEnvironmentTransport: {
        resolve: () => ({
          environmentId: 'peer',
          name: 'Peer',
          peerFingerprint: 'peer',
          pairingRevision: 1
        }),
        call: (_server, method, params) => {
          forwarded.push(params)
          return peer.dispatch({ id: 'forwarded', authToken: 'test', method, params })
        }
      }
    }
  )
  const dispatcher = new RpcDispatcher({ runtime: caller, methods: PREFLIGHT_METHODS })
  const read = (params: Record<string, unknown>) =>
    dispatcher.dispatch({
      id: 'models',
      authToken: 'test',
      method: 'preflight.agentModels',
      params: {
        agent: 'codex',
        worktreeId: 'folder:notes',
        worktreeHostId: 'runtime:peer',
        ...params
      }
    })

  const relisted = await read({ relist: true, requestId: 'req-remote' })
  expect(forwarded.at(-1)).toMatchObject({ relist: true, requestId: 'req-remote' })
  expect(ownerRead.mock.calls.at(-1)?.[0]).toMatchObject({ relist: true, requestId: 'req-remote' })
  expect(relisted).toMatchObject({
    ok: true,
    result: { observation: { requestId: 'req-remote', refreshed: true } }
  })

  // A plain read sends no relist, so the owner cannot claim a refresh for it.
  const plain = await read({})
  expect(forwarded.at(-1)).not.toHaveProperty('relist')
  expect(ownerRead.mock.calls.at(-1)?.[0]).not.toHaveProperty('relist')
  expect(plain).toMatchObject({ ok: true })
  expect(plain).not.toMatchObject({ result: { observation: { refreshed: true } } })

  // A correlated plain read keeps its requestId across hosts, still without relist.
  await read({ requestId: 'req-plain' })
  expect(forwarded.at(-1)).toMatchObject({ requestId: 'req-plain' })
  expect(forwarded.at(-1)).not.toHaveProperty('relist')
  expect(ownerRead.mock.calls.at(-1)?.[0]).toMatchObject({ requestId: 'req-plain' })
  expect(ownerRead.mock.calls.at(-1)?.[0]).not.toHaveProperty('relist')
})
