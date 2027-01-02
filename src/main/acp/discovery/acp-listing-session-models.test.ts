import { expect, it, vi } from 'vitest'
import {
  readSessionModels,
  type AcpModelCatalogSessionConnection,
  type AcpReadSessionModelsResult
} from './acp-listing-session-models'
import { GAJAE_CODE_LAUNCH_SPEC } from '../../gajae-code/gajae-code-acp-launch-spec'
import { runAgentModelCatalogSession } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'

it('deletes the disposable listing session when adopting its model list fails', async () => {
  const deleteSession = vi.fn(async () => undefined)
  const connection: AcpModelCatalogSessionConnection = {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { delete: {} } }
    }),
    start: async () => ({
      kind: 'new',
      sessionId: 'listing-1',
      response: { sessionId: 'listing-1' }
    }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing test never applies config options.
    setConfigOption: async () => ({ configOptions: [] }) as never,
    deleteSession,
    close: async () => true,
    requestExtension: async () => {
      throw new Error('unused')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only the dialect hook exercised here.
  const spec = {
    agent: 'gajae-code',
    dialect: {
      listModels: async () => {
        throw new Error('listing failed')
      }
    }
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only the session discovery kind supplied here.
  const listing = { kind: 'session', listingNamesConfiguredModel: true } as never
  await expect(
    readSessionModels({ spec, listing, connection, workspace: '/tmp/workspace' })
  ).rejects.toThrow('listing failed')
  expect(deleteSession).toHaveBeenCalledWith('listing-1')
})

it('deletes a GJC listing session before the runner closes a cancelled connection', async () => {
  const order: string[] = []
  const listStarted = Promise.withResolvers<void>()
  const controller = new AbortController()
  const connection: AcpModelCatalogSessionConnection = {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { delete: {} } }
    }),
    start: async () => ({
      kind: 'new',
      sessionId: 'listing-cancel',
      response: { sessionId: 'listing-cancel' }
    }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing test never applies config options.
    setConfigOption: async () => ({ configOptions: [] }) as never,
    deleteSession: async (sessionId) => {
      order.push(`delete:${sessionId}`)
    },
    close: async () => {
      order.push('close')
      return true
    },
    requestExtension: async () => {
      throw new Error('unused')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only the dialect hook exercised here.
  const spec = {
    agent: 'gajae-code',
    dialect: {
      probesModelEfforts: true,
      listModels: () => {
        listStarted.resolve()
        return new Promise(() => {})
      }
    }
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only the session discovery kind supplied here.
  const listing = { kind: 'session', listingNamesConfiguredModel: true } as never
  const running = runAgentModelCatalogSession(
    () => connection,
    (opened, ready) =>
      readSessionModels({
        spec,
        listing,
        connection: opened,
        workspace: '/tmp/workspace',
        ready
      }),
    { label: 'GJC listing', signal: controller.signal }
  )
  await listStarted.promise
  controller.abort()
  await expect(running).rejects.toThrow(/stopped/)
  expect(order).toEqual(['delete:listing-cancel', 'close'])
})

it('offers a verified GJC preset while its disposable session is still deleting', async () => {
  const deleting = Promise.withResolvers<void>()
  const startedDeleting = Promise.withResolvers<void>()
  let progress: AcpReadSessionModelsResult | undefined
  const connection: AcpModelCatalogSessionConnection = {
    initialize: async () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { delete: {} } }
    }),
    start: async () => ({
      kind: 'new',
      sessionId: 'listing',
      response: {
        sessionId: 'listing',
        configOptions: [
          {
            type: 'select',
            id: 'model',
            name: 'Preset',
            category: 'model',
            currentValue: 'fixture',
            options: [{ value: 'fixture', name: 'Fixture' }]
          }
        ]
      }
    }),
    setConfigOption: async () => ({ configOptions: [] }),
    deleteSession: () => {
      startedDeleting.resolve()
      return deleting.promise
    },
    close: async () => true,
    requestExtension: async (_method, params) => ({
      page: {
        complete: true,
        items:
          typeof params === 'object' &&
          params !== null &&
          'query' in params &&
          params.query === 'models.profiles.list'
            ? [{ id: 'fixture', displayName: 'Fixture', available: true }]
            : []
      }
    })
  }
  const spec = GAJAE_CODE_LAUNCH_SPEC
  if (spec.modelDiscovery.kind !== 'session') {
    throw new Error('GJC no longer lists from an ACP session')
  }
  const listed = readSessionModels({
    spec,
    listing: spec.modelDiscovery,
    connection,
    workspace: '/tmp/workspace',
    publish: (result) => {
      progress = result
    }
  })
  try {
    await Promise.race([startedDeleting.promise, listed])
    expect(progress?.models.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: 'gajae-code/fixture', label: 'Fixture' }
    ])
  } finally {
    deleting.resolve()
    await listed
  }
})
