// An older client is not shown rules it can't read. Its edit must neither remove them without a word nor
// be refused when it only renames.
import { expect, it, vi } from 'vitest'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { AutomationUpdateFields } from '#shared/rpc-contract/automations/automation-params'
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
const REFUSED = expect.stringContaining('up-to-date Orca')

// What a rename sends, by the code at each tag; the zone is that computer's own.
const RENAMES = {
  'v1.4.290': {
    name: 'Ships',
    prompt: saved.prompt,
    timezone: 'America/New_York',
    missedRunGraceMinutes: 720
  },
  'v1.4.308': { name: 'Ships', prompt: saved.prompt, missedRunGraceMinutes: 720 },
  'v1.4.327': { name: 'Ships' }
}

it.each(Object.entries(RENAMES))(
  'takes a rename by %s, and changes nothing else',
  async (_, sent) => {
    for (const of of [{}, { timezoneExplicit: true }, { ...EVENT_ONLY_SCHEDULE }]) {
      const words = 'prompt' in sent ? { name: 'Ships', prompt: saved.prompt } : { name: 'Ships' }
      expect(await edit(sent, of)).toEqual(words)
    }
    // With a new schedule in the same save it is no rename.
    const schedule = { rrule: 'FREQ=HOURLY', dtstart: 2 }
    expect(await edit({ ...sent, ...schedule })).toEqual(REFUSED)
  }
)

it.each([...Object.keys(AutomationUpdateFields.shape), 'aFieldOfTomorrow'])(
  'takes a new %s only when it leaves the start alone',
  async (field) => {
    const starts = ['on', 'once', 'rrule', 'dtstart', 'timezoneExplicit', 'missedRunGraceMinutes']
    const value =
      field === 'bot' ? { ...heron, runsIn: 'chat' } : field === 'on' ? [slack, slack] : 'new'
    const sent = { [field]: value }
    const start = [...starts, 'aFieldOfTomorrow'].includes(field)
    // A zone with nobody's choice behind it is left out.
    expect(await edit(sent)).toEqual(start ? REFUSED : field === 'timezone' ? {} : sent)
    expect(await edit(sent, {}, DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES)).toEqual(sent)
    expect(await edit(sent, { on: [slack] })).toEqual(sent)
    expect(await edit({ [field]: undefined, name: 'Ships' })).toEqual({ name: 'Ships' })
  }
)

it('takes back what it was shown, and refuses another bot and a zone somebody chose', async () => {
  expect(await edit({ on: [slack], bot: heron, rrule: saved.rrule })).toEqual({ bot: heron })
  expect(await edit({ bot: { ...heron, botId: 'wren' } })).toEqual(REFUSED)
  const named = { timezone: 'America/New_York', timezoneExplicit: true }
  expect(await edit(named, { timezoneExplicit: true })).toEqual(REFUSED)
  expect(await edit({ ...named, name: 'Ships' }, named)).toEqual({ name: 'Ships' })
})

it.each<AutomationEventTrigger>([
  inLark,
  { id: 'x', source: 'telegram', event: 'message' },
  { id: 'x', source: 'gmail', event: 'new_email' }
])('keeps the $source rule it was not shown', async (hidden) => {
  for (const on of [[], [{ ...slack, id: 's2' }]]) {
    expect(await edit({ on }, { on: [slack, hidden] })).toEqual(REFUSED)
  }
})
