import { describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { formatCommandHelp } from '../discovery/help'
import type { HandlerContext } from '../dispatch/dispatch'
import { COMMAND_SPECS } from '../specs'
import { BOT_ITEM_HANDLERS } from './bot-items'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
const SHOW_SPEC = COMMAND_SPECS.find((spec) => spec.path.join(' ') === 'bot item show')!

function parseShow(argv: string[]) {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

function makeCliContext(
  flags: Map<string, string | boolean>,
  options: {
    json?: boolean
    bots?: ReturnType<typeof makeTestBot>[]
    itemOwnerBotId?: string
  } = {}
) {
  const calls: { method: string; params: unknown }[] = []
  const bots = options.bots ?? [
    makeTestBot({ id: 'bot-alpha', name: 'Alpha' }),
    makeTestBot({ id: 'bot-beta', name: 'Beta' })
  ]
  const ownerBotId = options.itemOwnerBotId ?? 'bot-beta'
  const ownerName = bots.find((bot) => bot.id === ownerBotId)?.name ?? ownerBotId
  const item = makeTestBotItem(7, {
    owner: { botId: ownerBotId, name: ownerName },
    title: 'Cross-bot task'
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI handler reads only cwd, json, flags and client.call.
  const context = {
    cwd: '/tmp',
    json: options.json ?? false,
    flags,
    client: {
      call: async (method: string, params?: unknown) => {
        calls.push({ method, params })
        if (method === 'bots.list') {
          return { ok: true, result: { bots, threadReplies: true } }
        }
        if (method === 'bots.items.show') {
          return { ok: true, result: { item, events: [] } }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }
  } as unknown as HandlerContext

  return { context, calls }
}

describe('bot item show --bot CLI', () => {
  const handler = BOT_ITEM_HANDLERS['bot item show']!

  it('accepts --bot with positional <id>, --id, --after, --json, and --environment and documents it in --help', () => {
    const positional = parseShow([
      'bot',
      'item',
      'show',
      '7',
      '--bot',
      'Beta',
      '--after',
      'e41',
      '--json',
      '--environment',
      'local'
    ])
    expect(positional.commandPath).toEqual(['bot', 'item', 'show'])
    expect(positional.flags.get('id')).toBe('7')
    expect(positional.flags.get('bot')).toBe('Beta')
    expect(positional.flags.get('after')).toBe('e41')
    expect(positional.flags.get('json')).toBe(true)
    expect(positional.flags.get('environment')).toBe('local')

    const withIdFlag = parseShow(['bot', 'item', 'show', '--id', '7', '--bot', 'Beta'])
    expect(withIdFlag.flags.get('id')).toBe('7')
    expect(withIdFlag.flags.get('bot')).toBe('Beta')

    const botFirst = parseShow(['bot', 'item', 'show', '--bot', 'Beta', '7'])
    expect(botFirst.flags.get('id')).toBe('7')
    expect(botFirst.flags.get('bot')).toBe('Beta')

    expect(() => parseShow(['bot', 'item', 'show', '7', '--id', '7', '--bot', 'Beta'])).toThrow(
      'Pass --id either positionally or as a flag, not both.'
    )

    const help = formatCommandHelp(SHOW_SPEC)
    expect(help).toContain(
      'Usage: orca bot item show <id> [--bot <name>] [--after <eventId>] [--json]'
    )
    expect(help).toContain('--id <id>')
    expect(help).toContain('--bot <name>')
    expect(help).toContain('--after <eventId>')
  })

  it('resolves --bot case-insensitively, forwards botId and --after, and leaves calls without --bot unscoped', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const jsonRun = makeCliContext(
        new Map<string, string | boolean>([
          ['id', '7'],
          ['bot', 'beta'],
          ['after', 'e41']
        ]),
        { json: true }
      )
      await handler(jsonRun.context)
      expect(jsonRun.calls).toEqual([
        { method: 'bots.list', params: undefined },
        {
          method: 'bots.items.show',
          params: expect.objectContaining({
            item: '7',
            botId: 'bot-beta',
            after: 'e41'
          })
        }
      ])
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('"botId": "bot-beta"'))

      logSpy.mockClear()
      const textRun = makeCliContext(
        new Map<string, string | boolean>([
          ['id', '7'],
          ['bot', 'Beta']
        ]),
        { json: false }
      )
      await handler(textRun.context)
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('item 7 · In progress · Cross-bot task')
      )
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('owner Beta'))

      const unscopedRun = makeCliContext(new Map<string, string | boolean>([['id', '7']]), {
        json: true
      })
      await handler(unscopedRun.context)
      expect(unscopedRun.calls).toEqual([{ method: 'bots.items.show', params: { item: '7' } }])
    } finally {
      logSpy.mockRestore()
    }
  })

  it('rejects valueless, empty, and whitespace --bot before calling the host', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      for (const value of [true, '', '   '] as const) {
        const { context, calls } = makeCliContext(
          new Map<string, string | boolean>([
            ['id', '7'],
            ['bot', value]
          ])
        )
        await expect(handler(context)).rejects.toMatchObject({
          code: 'invalid_argument',
          message: 'Missing value for --bot'
        })
        expect(calls).toEqual([])
      }
    } finally {
      logSpy.mockRestore()
    }
  })

  it('rejects an unknown --bot name and guards against an older host returning another bot item', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const unknownBot = makeCliContext(
        new Map<string, string | boolean>([
          ['id', '7'],
          ['bot', 'Ghost']
        ])
      )
      await expect(handler(unknownBot.context)).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'No bot named Ghost'
      })
      expect(unknownBot.calls).toEqual([{ method: 'bots.list', params: undefined }])

      const olderHostMismatch = makeCliContext(
        new Map<string, string | boolean>([
          ['id', '7'],
          ['bot', 'Beta']
        ]),
        { itemOwnerBotId: 'bot-alpha' }
      )
      await expect(handler(olderHostMismatch.context)).rejects.toMatchObject({
        code: 'not_found',
        message: `Item 7 is not Beta's. Run \`orca bot item list --bot "Beta" --all\` to list its items.`
      })
    } finally {
      logSpy.mockRestore()
    }
  })
})
