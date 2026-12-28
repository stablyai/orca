import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs/index'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import type { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'

afterEach(() => {
  vi.restoreAllMocks()
})

const BOTS = [
  { id: 'bot-ranger', name: 'Ranger', agent: 'claude' },
  { id: 'bot-scout', name: 'Scout', agent: 'claude' }
]

const automation = (id: string, botId: string | null) => ({
  id,
  name: `reminder ${id}`,
  agentId: 'claude',
  enabled: true,
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=10',
  dtstart: 0,
  nextRunAt: 0,
  ...(botId ? { bot: { botId, runsIn: 'chat', resultsTo: 'chat' } } : {})
})

const AUTOMATIONS = [
  automation('a-ranger', 'bot-ranger'),
  automation('a-scout', 'bot-scout'),
  automation('a-project', null),
  automation('a-orphan', 'bot-deleted')
]

/** What `orca <argv>` prints against a host holding BOTS and AUTOMATIONS. */
async function runCli(argv: string[]): Promise<string> {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  const call = vi.fn(async (method: string, params?: { id?: string }) => {
    switch (method) {
      case 'bots.list':
        return { result: { bots: BOTS, threadReplies: true } }
      case 'automation.list':
        return { result: { automations: AUTOMATIONS } }
      case 'automation.show':
        return { result: { automation: AUTOMATIONS.find(({ id }) => id === params?.id) } }
      case 'automation.delete':
        return { result: { removed: true, id: params?.id } }
    }
    throw new Error(`unexpected ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths only call client.call and read isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await AUTOMATION_HANDLERS[parsed.commandPath.join(' ')]!({
    flags: parsed.flags,
    client,
    cwd: '/',
    json: parsed.flags.has('json')
  })
  return String(log.mock.calls[0]?.[0])
}

/** The automation ids `orca automations list <argv> --json` prints. */
async function listIds(argv: string[]): Promise<string[]> {
  const printed = JSON.parse(await runCli(['automations', 'list', ...argv, '--json']))
  return printed.result.automations.map((entry: { id: string }) => entry.id)
}

describe('automations list --bot', () => {
  it('lists only the automations the named bot owns, matched by name in any case', async () => {
    expect(await listIds(['--bot', 'ranger'])).toEqual(['a-ranger'])
  })

  // `--bot "$UNSET"` must not fall back to every bot's automations.
  it('refuses an empty --bot instead of listing every automation', async () => {
    await expect(listIds(['--bot', ''])).rejects.toThrow('Missing value for --bot')
  })

  it('refuses a bot name the host does not have instead of listing every automation', async () => {
    await expect(listIds(['--bot', 'Rangr'])).rejects.toThrow('No bot named Rangr')
  })
})

describe('automations remove', () => {
  it('names the removed automation and its owning bot', async () => {
    expect(await runCli(['automations', 'remove', 'a-ranger'])).toBe(
      'Removed automation a-ranger "reminder a-ranger" (bot Ranger).'
    )
  })

  it("names a deleted bot's automation by the bot id it kept", async () => {
    expect(await runCli(['automations', 'remove', 'a-orphan'])).toBe(
      'Removed automation a-orphan "reminder a-orphan" (bot bot-deleted).'
    )
  })
})
