import { afterEach, expect, it, vi } from 'vitest'
import { AUTOMATION_HANDLERS } from './automations'

type Flags = [string, string | boolean][]
type Save = { command: 'create' | 'edit'; flags: Flags; wasEnabled: boolean }

const CREATE: Save = {
  command: 'create',
  flags: [
    ['name', 'Daily'],
    ['prompt', 'Check in'],
    ['bot', 'Bo'],
    ['trigger', 'daily']
  ],
  wasEnabled: true
}
const EDIT: Save = {
  command: 'edit',
  flags: [
    ['id', 'a1'],
    ['name', 'Renamed']
  ],
  wasEnabled: true
}
const ENABLE: Save = {
  command: 'edit',
  flags: [
    ['id', 'a1'],
    ['enabled', true]
  ],
  wasEnabled: false
}

afterEach(() => vi.restoreAllMocks())

/** The nextRunAt line printed when the bot, paused before the save, is `after` once it lands. */
async function savedNextRun(
  { command, flags, wasEnabled }: Save,
  after: 'paused' | 'resumed' | 'unreadable'
): Promise<string | undefined> {
  let saved = false
  const automation = {
    id: 'a1',
    name: 'Daily',
    prompt: 'Check in',
    agentId: 'claude',
    enabled: wasEnabled,
    bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
    rrule: 'FREQ=DAILY;BYHOUR=0;BYMINUTE=0',
    dtstart: 1,
    nextRunAt: Date.UTC(2030, 0, 1),
    workspaceMode: 'existing'
  }
  const reply = (method: string) => {
    if (saved && after === 'unreadable') {
      throw new Error('connection lost')
    }
    const paused = !saved || after === 'paused'
    switch (method) {
      case 'status.get':
        return { capabilities: [] }
      case 'bots.list':
        return { bots: [{ id: 'b1', name: 'Bo', agent: 'claude', paused }] }
      case 'automation.show':
        return {
          automation: { ...automation },
          ...(automation.enabled && paused ? { pausedBotAutomationIds: ['a1'] } : {})
        }
      case 'automation.create':
      case 'automation.update':
        saved = true
        automation.enabled = true
        return { automation: { ...automation } }
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
  const client = {
    isRemote: false,
    call: async (method: string) => ({ id: '1', ok: true, result: reply(method) })
  }
  let printed = ''
  vi.spyOn(console, 'log').mockImplementation((text) => void (printed += `${text}\n`))
  await AUTOMATION_HANDLERS[`automations ${command}`]!({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: create and edit use only client.call and client.isRemote.
    client: client as never,
    cwd: '/',
    json: false
  })
  return /^nextRunAt: .*$/m.exec(printed)?.[0]
}

it.each([
  ['create', CREATE],
  ['edit', EDIT],
  ['edit --enabled', ENABLE]
])('%s prints whether the bot is paused once the save lands', async (_name, save) => {
  expect(await savedNextRun(save, 'resumed')).toBe('nextRunAt: 2030-01-01T00:00:00.000Z')
  expect(await savedNextRun(save, 'paused')).toBe('nextRunAt: none')
})

it.each([
  ['create', CREATE],
  ['edit', EDIT],
  ['edit --enabled', ENABLE]
])(
  '%s says the next run is unknown when its bot cannot be read after the save',
  async (_name, save) => {
    expect(await savedNextRun(save, 'unreadable')).toBe('nextRunAt: unknown')
  }
)
