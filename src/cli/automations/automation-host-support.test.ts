import { expect, it, vi } from 'vitest'
import { AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'
import type { RuntimeClient } from '../runtime/client'
import { createBotAutomation, getBotTargetFlags } from './automation-bot-create'

it("refuses --results-to new-chat before saving on a host that can't list each run's chat", async () => {
  const create = async (resultsTo: string, capabilities: string[]) => {
    const methods: string[] = []
    const call = vi.fn(async (method: string) => {
      methods.push(method)
      return {
        result:
          method === 'status.get'
            ? { capabilities }
            : {
                bots: [{ id: 'bot-1', name: 'ops-bot', agent: 'claude' }],
                automation: { id: 'a-1' }
              }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands only call client.call.
    const client = { call } as unknown as RuntimeClient
    const flags = new Map([
      ['bot', 'ops-bot'],
      ['name', 'Daily report'],
      ['prompt', 'Write the report.'],
      ['results-to', resultsTo]
    ])
    const bot = (await getBotTargetFlags(flags, client, undefined, { dtstart: 0 }))!
    const refusal = await createBotAutomation(
      client,
      flags,
      bot,
      { rrule: 'FREQ=DAILY', dtstart: 0 },
      undefined
    ).then(
      () => null,
      (error: { code?: string }) => error.code
    )
    return { refusal, saved: methods.includes('automation.create') }
  }

  expect(await create('new-chat', [])).toEqual({ refusal: 'incompatible_runtime', saved: false })
  expect(await create('new-chat', [AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY])).toEqual({
    refusal: null,
    saved: true
  })
  expect(await create('none', [])).toEqual({ refusal: null, saved: true })
})
