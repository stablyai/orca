import { expect, it, vi } from 'vitest'
import {
  readSessionModels,
  type AcpModelCatalogSessionConnection
} from './acp-listing-session-models'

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
  await expect(readSessionModels(spec, listing, connection, '/tmp/workspace')).rejects.toThrow(
    'listing failed'
  )
  expect(deleteSession).toHaveBeenCalledWith('listing-1')
})
