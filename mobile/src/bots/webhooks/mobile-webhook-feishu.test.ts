import { describe, expect, it } from 'vitest'
import { webhooksListRead } from './mobile-webhook-operations'
import { webhookCallLine, webhookResultsTo } from './mobile-webhook-copy'

// The phone reads a hook set to the owner's Feishu DM from a newer host: it must keep the row (a
// schema that lacked 'feishu' dropped it) and name the destination without falling into Chat copy.
const hook = (resultsTo: unknown) => ({
  hookId: 'hook-1',
  botId: 'bot-scout',
  state: 'live' as const,
  url: 'https://connector.orca.dev/hooks/hook-1/key',
  adapter: 'github' as const,
  lastCall: null,
  host: 'online' as const,
  automationName: 'Nightly check',
  deletesAutomation: false,
  resultsTo,
  filters: {},
  pendingCalls: 0,
  keyGeneration: 1
})

const read = webhooksListRead.operation.read

const t = (_key: string, fallback: string, vars?: Record<string, unknown>): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(vars?.[name] ?? ''))

describe('a webhook whose results go to the owner’s Feishu DM', () => {
  it('keeps the hook, alone or beside others', () => {
    expect(read({ hooks: [hook('feishu')] }).value.hooks).toHaveLength(1)
    const mixed = read({ hooks: [hook('chat'), hook('feishu')] })
    expect(mixed.value.hooks).toHaveLength(2)
    expect(mixed.salvage.droppedCount).toBe(0)
  })

  it('names the destination instead of the Chat', () => {
    expect(webhookResultsTo('feishu', t)).toBe('results to your Feishu DM')
    const line = webhookCallLine(
      { kind: 'call', callId: 'c1', receivedAt: 1, state: 'started', runNumber: 3 },
      'Scout',
      'feishu',
      t
    )
    // The recent-calls detail names the DM, not the Chat a missing branch would fall back to.
    expect(line.detail).toBe('run #3 in your Feishu DM')
  })
})
