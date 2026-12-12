import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  AUTOMATION_EVENT_TRIGGER_HANDLERS,
  getEventTriggersFlag
} from './automation-event-triggers-cli'

function createTriggerOptionsContext(flags: Record<string, string | boolean>) {
  const client = { call: vi.fn() } as unknown as HandlerContext['client']
  return {
    client,
    flags: new Map(Object.entries(flags)),
    json: true,
    cwd: process.cwd(),
    positionals: []
  } as unknown as HandlerContext
}

describe('automations event triggers CLI flag validation', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --source (%s) on automations trigger-options instead of listing all sources',
    async (_label, source) => {
      const ctx = createTriggerOptionsContext({ source })
      await expect(
        AUTOMATION_EVENT_TRIGGER_HANDLERS['automations trigger-options'](ctx)
      ).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --source')
      )
    }
  )

  it('accepts a valid --source on automations trigger-options', async () => {
    const ctx = createTriggerOptionsContext({ source: 'slack' })
    await expect(
      AUTOMATION_EVENT_TRIGGER_HANDLERS['automations trigger-options'](ctx)
    ).resolves.toBeUndefined()
  })

  it.each([
    ['empty trailing entry', ['slack.mentioned', ''].join(REPEATED_FLAG_SEPARATOR)],
    ['whitespace trailing entry', ['slack.mentioned', '   '].join(REPEATED_FLAG_SEPARATOR)],
    ['single empty entry', ''],
    ['single whitespace entry', '   ']
  ])('rejects blank --on (%s) instead of silently dropping it', (_label, raw) => {
    expect(() => getEventTriggersFlag(new Map([['on', raw]]))).toThrowError(
      new RuntimeClientError('invalid_argument', 'Missing value for --on')
    )
  })

  it('parses valid repeated --on flags and returns undefined when absent', () => {
    expect(getEventTriggersFlag(new Map())).toBeUndefined()
    const triggers = getEventTriggersFlag(
      new Map([['on', ['slack.mentioned', 'github.pr_opened'].join(REPEATED_FLAG_SEPARATOR)]])
    )
    expect(triggers?.map((trigger) => trigger.event)).toEqual(['mentioned', 'pr_opened'])
  })
})
