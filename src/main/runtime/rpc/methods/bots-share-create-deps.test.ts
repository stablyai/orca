import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { botShareCreateDeps } from './bots-share-create-deps'

describe('bot share schedule import', () => {
  it('carries the schedule-spread opt-out onto the created automation, paused', async () => {
    const createAutomation = vi.fn(async () => ({}))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the deps factory reads only bots and createAutomation.
    const runtime = { bots: {}, createAutomation } as unknown as OrcaRuntimeService
    const deps = botShareCreateDeps(runtime)
    const bot = makeTestBot({ agent: 'claude' })

    await deps.createPausedSchedule(bot, {
      name: 'Hourly',
      prompt: 'Check.',
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      skipScheduleSpread: true
    })
    expect(createAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ skipScheduleSpread: true, enabled: false }),
      undefined,
      undefined,
      undefined
    )

    await deps.createPausedSchedule(bot, {
      name: 'Daily',
      prompt: 'Check.',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'
    })
    expect(createAutomation).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ skipScheduleSpread: true }),
      undefined,
      undefined,
      undefined
    )
  })
})
