import { expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { harness, HOME, record } from './agent-model-catalog-account-list-test-support'
import { resolveAgentModelCatalogReadRecords } from './agent-model-catalog-running-account'
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'

it('live reads omit a held notSignedIn while at-rest reads and non-auth unavailability still report it', async () => {
  const saved = record('a', 'claude')
  const view = agentSessionConversationView(saved)
  let liveHome: typeof HOME | undefined = HOME
  const scopeDeps = {
    getConversation: (id: string) => (id === 'a' ? view : undefined),
    getRecord: (id: string) => (id === 'a' ? saved : undefined),
    drivesRecord: () => true,
    liveAccountHome: () => liveHome,
    launchAccountHome: async () => HOME
  }

  let error = new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'managed' })
  const { read, service } = harness('claude', {
    getConversation: scopeDeps.getConversation,
    getRecord: scopeDeps.getRecord,
    probes: {
      claude: async () => {
        throw error
      }
    }
  })

  // Live read on a running agent whose account folder probes signed out reports no notSignedIn.
  const liveRecords = await resolveAgentModelCatalogReadRecords(scopeDeps, {
    agent: 'claude',
    sessionId: 'a'
  })
  expect(liveRecords?.live).toBe(true)
  const liveAnswer = await read('a', { records: liveRecords, waitForListing: true })
  expect(liveAnswer.unavailable).toBeUndefined()

  // Once the agent is at rest, the same held notSignedIn is reported for the launch account.
  liveHome = undefined
  const atRestRecords = await resolveAgentModelCatalogReadRecords(scopeDeps, {
    agent: 'claude',
    sessionId: 'a'
  })
  expect(atRestRecords?.live).toBe(false)
  const atRestAnswer = await read('a', { records: atRestRecords, waitForListing: true })
  expect(atRestAnswer.unavailable).toEqual({ reason: 'notSignedIn', account: 'managed' })

  // Non-auth unavailability (cliMissing) still reports even on a live read.
  liveHome = HOME
  error = new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
  const liveMissingRecords = await resolveAgentModelCatalogReadRecords(scopeDeps, {
    agent: 'claude',
    sessionId: 'a'
  })
  const liveMissingAnswer = await service.read({
    agent: 'claude',
    sessionId: 'a',
    records: liveMissingRecords,
    relist: true,
    waitForListing: true
  })
  expect(liveMissingAnswer.unavailable).toEqual({ reason: 'cliMissing' })
})
