import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOTS_CHAT_RESET_FIRST_MESSAGE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  findCommandSpec,
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../arguments/args'
import { COMMAND_SPECS } from '../specs'
import { formatCommandHelp } from '../discovery/help'
import { BOT_HANDLERS } from './bot'

const CALLS: { method: string; params: unknown }[] = []

function fakeClient(capabilities: readonly string[] | null, getCliStatus?: () => Promise<unknown>) {
  CALLS.length = 0
  return {
    isRemote: false,
    userDataPath: '/nonexistent-orca-user-data',
    getCliStatus:
      getCliStatus ??
      (async () => ({
        id: 'rpc-0',
        ok: true,
        result: {
          runtime: {
            reachable: true,
            capabilities: capabilities ?? [BOTS_CHAT_RESET_FIRST_MESSAGE_RUNTIME_CAPABILITY]
          },
          graph: { state: 'ready' }
        }
      })),
    call: async (method: string, params?: unknown) => {
      CALLS.push({ method, params })
      return { id: 'rpc-1', ok: true, result: { sessionId: 'new-home' } }
    }
  }
}

async function run(client: unknown, flags: [string, string | boolean][], json = false) {
  const lines: string[] = []
  const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  const handler = BOT_HANDLERS['bot new-chat']
  if (!handler) {
    throw new Error('bot new-chat handler is missing')
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the fields this fake supplies.
    await handler({ flags: new Map(flags), client, cwd: '/tmp', json } as never)
  } finally {
    spy.mockRestore()
  }
  return lines.join('\n')
}

describe('orca bot new-chat --text', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('accepts --text-file and refuses unknown flags in the command spec', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parse = (...argv: string[]) =>
      normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const parsed = parse('bot', 'new-chat', '--text-file', '-', '--json')
    expect(findCommandSpec(COMMAND_SPECS, parsed.commandPath)?.path).toEqual(['bot', 'new-chat'])
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
    expect(parsed.flags.get('text-file')).toBe('-')
    expect(() =>
      validateCommandAndFlags(COMMAND_SPECS, parse('bot', 'new-chat', '--bogus'))
    ).toThrow('Unknown flag --bogus')
  })

  it('documents --text-file <path|-> and stdin in the command help', () => {
    const spec = findCommandSpec(COMMAND_SPECS, ['bot', 'new-chat'])
    if (!spec) {
      throw new Error('bot new-chat spec is missing')
    }
    const line = formatCommandHelp(spec)
      .split('\n')
      .map((entry) => entry.trimStart())
      .find((entry) => entry.startsWith('--text-file'))
    expect(line).toMatch(/^--text-file <path\|->\s+.*\bstdin\b/)
  })

  it('sends the --text-file contents as the new Home Chat’s first message', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    const dir = mkdtempSync(join(tmpdir(), 'orca-bot-new-chat-'))
    try {
      const file = join(dir, 'handoff.md')
      writeFileSync(file, '# 交接稿\n继续任务', 'utf8')
      const out = await run(fakeClient(null), [['text-file', file]], true)
      expect(CALLS.map((call) => call.method)).toEqual(['bots.chat.reset'])
      expect(CALLS[0]?.params).toEqual({ firstMessage: '# 交接稿\n继续任务' })
      expect(out).toContain('"sessionId": "new-home"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads --text as the first message', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    await run(fakeClient(null), [['text', 'continue from here']])
    expect(CALLS[0]?.params).toEqual({ firstMessage: 'continue from here' })
  })

  it('refuses before resetting when the host would drop firstMessage', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    const client = fakeClient([])
    await expect(run(client, [['text', 'continue from here']])).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    expect(CALLS).toEqual([])
  })

  it('starts a plain new Home Chat on a host without the capability', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    const client = fakeClient(null, async () => {
      throw new Error('a plain new-chat must not read host status')
    })
    const out = await run(client, [], false)
    expect(CALLS.map((call) => call.method)).toEqual(['bots.chat.reset'])
    expect(CALLS[0]?.params).toEqual({})
    expect(out).toBe('Started a new Home Chat. The old one stays in history.')
  })
})
