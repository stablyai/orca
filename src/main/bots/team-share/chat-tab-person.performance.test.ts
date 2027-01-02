import { expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { chatPersonOf } from './chat-tab-person'

// #71701 doubled existing-database probes on ordinary chat close.
it('looks up the database once per chat and sees a database created between closes', () => {
  vi.useFakeTimers()
  const session = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
  let db: OrchestrationDb | null = null
  let probes = 0
  const sources = {
    parts: {
      orchestration: {
        getExistingOrchestrationDb: () => {
          probes++
          return db
        },
        getOrchestrationDb: () => {
          throw new Error('unexpected creation')
        }
      },
      commands: {
        automations: {
          listRuns: () => [],
          show: () => {
            throw new Error('no automation')
          }
        }
      }
    }
  }
  try {
    chatPersonOf(sources, [], session)
    expect(probes).toBe(1)
    db = new OrchestrationDb(':memory:')
    chatPersonOf(sources, [], session)
    expect(probes).toBe(2)
  } finally {
    db?.close()
    vi.useRealTimers()
  }
})
