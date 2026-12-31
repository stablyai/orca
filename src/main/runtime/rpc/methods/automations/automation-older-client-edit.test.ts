// An older client is not shown rules it can't read. Its edit must neither remove them without a word nor
// be refused when it only renames.
import { expect, it, vi } from 'vitest'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../client/desktop-renderer-runtime-capabilities'
import { AUTOMATION_METHODS } from './automations'

const slack = { id: 's1', source: 'slack', event: 'message' } as const
const inLark = { id: 'x', source: 'lark', event: 'message' } as const
const heron = { botId: 'heron', runsIn: 'new', resultsTo: 'chat' }
const saved = {
  id: 'a1',
  name: 'Boats',
  prompt: 'Count them.',
  enabled: true,
  bot: heron,
  on: [slack, inLark],
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1,
  timezone: 'Europe/Berlin',
  missedRunGraceMinutes: 720
}
const update = AUTOMATION_METHODS.find(({ name }) => name === 'automation.update')!

/** Edits the automation as a client with these capabilities: what is saved, or why it was refused. */
async function edit(updates: object, of: object = {}, clientCapabilities: readonly string[] = []) {
  const current = { ...saved, ...of }
  const save = vi.fn(async (_id: string, patch: object) => ({ ...current, ...patch }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an edit with no caller reads only these.
  const runtime = {
    parts: {
      commands: {
        automations: { show: () => current, update: save, ownerPrecondition: () => null }
      }
    }
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler's own types can't be named through the list.
  const call = [
    { id: 'a1', updates },
    { runtime, clientCapabilities }
  ] as unknown as [never, never]
  const refused = await update.handler(...call).then(
    () => null,
    (error: Error) => error.message
  )
  return refused ?? save.mock.calls[0]?.[1]
}
const REFUSED =
  "This automation uses features your version of Orca doesn't support. Update Orca to edit it."
const today = DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES

// What a rename sends, by the code at each tag; the zone is that computer's own.
it.each([
  [
    'v1.4.290',
    {
      name: 'Ships',
      prompt: saved.prompt,
      timezone: 'America/New_York',
      missedRunGraceMinutes: 720
    }
  ],
  ['v1.4.308', { name: 'Ships', prompt: saved.prompt, missedRunGraceMinutes: 720 }],
  ['v1.4.327', { name: 'Ships' }]
])('takes a rename by %s, also with a new schedule', async (_, sent) => {
  expect(await edit(sent)).toEqual(sent)
  const scheduled = { ...sent, rrule: 'FREQ=HOURLY', dtstart: 2, missedRunGraceMinutes: 5 }
  expect(await edit(scheduled)).toEqual(scheduled)
})

it.each([
  ['other rules', { on: [{ ...slack, id: 's2' }] }, {}],
  ['no rules', { on: [] }, {}],
  ['a one-time run', { once: {} }, {}],
  ['a one-time run no more', { once: null }, { once: {} }],
  ['another bot', { bot: { ...heron, botId: 'wren' } }, {}]
])('refuses %s only from a client that was not shown every rule', async (_, sent, of) => {
  expect(await edit(sent, of)).toEqual(REFUSED)
  expect(await edit(sent, of, today)).toEqual(sent)
  expect(await edit(sent, { ...of, on: [slack] })).toEqual(sent)
})

it('keeps every rule when it gets back the ones it showed, and lets the bot’s place change', async () => {
  const once = { by: 5 }
  const sent = { on: [slack], once, bot: { ...heron, runsIn: 'chat' } }
  expect(await edit(sent, { once: { by: 1 } })).toEqual({ once, bot: sent.bot })
})

it.each<AutomationEventTrigger>([
  { id: 'x', source: 'telegram', event: 'message' },
  { id: 'x', source: 'gmail', event: 'new_email' }
])('keeps the $source rule it was not shown', async (hidden) => {
  expect(await edit({ on: [] }, { on: [slack, hidden] })).toEqual(REFUSED)
})
