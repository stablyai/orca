import { describe, expect, it } from 'vitest'
import { connectorTriggers } from './connector-triggers'

describe('connector triggers', () => {
  it('never sends a fleet rule to Orca Cloud', () => {
    const sent = connectorTriggers([
      {
        id: 'auto-1',
        enabled: true,
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
        missedRunGraceMinutes: 30,
        on: [
          { id: 'r-fleet', source: 'fleet', event: 'worker_failed', pools: ['ci-pool'] },
          { id: 'r-gh', source: 'github', event: 'pr_opened', in: ['acme/acme-web'] }
        ]
      }
    ])
    expect(sent.map((trigger) => trigger.id)).toEqual(['r-gh'])
  })
})
