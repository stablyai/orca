import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'

const PATHS = COMMAND_SPECS.map((spec) => spec.path)
const SECRET = 'synthetic-secret-value'
const HOST = {
  defaultTuiAgent: 'claude',
  agentDefaultArgs: { claude: '--verbose', codex: '--search' },
  agentDefaultEnv: { claude: { DEMO_TOKEN: SECRET } },
  agentCmdOverrides: {},
  hostNotifications: { enabled: true, terminalBell: false },
  worktreeVisibilityDefaults: { external: 'show', customSources: [] },
  workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules(),
  visibleTaskProviders: ['github', 'linear'],
  defaultTaskSource: 'github',
  nativeChatPromptSuggestionPredictor: { mode: 'agent', agentId: 'claude', model: 'haiku' },
  providerAccountOrder: { claude: ['a'], codex: ['b'] }
}

afterEach(() => vi.restoreAllMocks())

/** Runs the real parser, checks and handler. `write` answers for the host. */
async function run(argv: string[], write: (params: unknown) => unknown = () => HOST) {
  const writes: [string, unknown][] = []
  const client = new RuntimeClient()
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method !== 'settings.get') {
      writes.push([method, params])
    }
    const settings = method === 'settings.get' ? HOST : write(params)
    return { id: '1', ok: true, result: { settings }, _meta: { runtimeId: 'rt-1' } }
  })
  let output = ''
  vi.spyOn(console, 'log').mockImplementation((text: unknown) => {
    output += `${String(text)}\n`
  })
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(['settings', ...argv], PATHS, COMMAND_SPECS)
  )
  let error: unknown
  try {
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    await dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: '/tmp',
      json: parsed.flags.has('json')
    })
  } catch (thrown) {
    error = thrown
  }
  return { output, writes, error: error instanceof Error ? error.message : undefined }
}

it('never prints an environment value', async () => {
  const key = 'agentDefaultEnv.claude.DEMO_TOKEN'
  const refused = () => {
    throw new RuntimeClientError('invalid_argument', 'Invalid input')
  }
  const runs = [
    await run(['get']),
    await run(['get', '--json']),
    await run(['get', 'agentDefaultEnv', '--json']),
    await run(['get', key]),
    await run(['set', key, `"${SECRET}"`]),
    await run(['set', key, `"${SECRET}"`, '--json']),
    await run(['set', key, SECRET]),
    await run(['set', key, `--${SECRET}`]),
    await run(['set', key, 'two', SECRET]),
    await run(['get', key, `--${SECRET}`]),
    await run(['set', '--value', `"a agentDefaultEnv.${SECRET}"`, '--key', key, '--typo']),
    await run(['set', key, `--environment=${SECRET}`]),
    await run(['set', SECRET, key]),
    await run(['set', key, `"${SECRET}"`], refused)
  ]
  for (const { output, error } of runs) {
    expect(output + error).not.toContain(SECRET)
  }
  expect(runs[0]!.output).toContain('"DEMO_TOKEN":"<hidden>"')
  expect(runs[3]!.output).toBe('"<hidden>"\n')
  for (const { error, writes } of runs.slice(6, 11)) {
    expect(error).toBeTruthy()
    expect(writes).toEqual([])
  }
  // Copying what `settings get` printed would replace the real value.
  expect((await run(['set', key, '"<hidden>"'])).writes).toEqual([])
})

it('changes one entry without sending the others', async () => {
  expect(await run(['set', 'agentDefaultArgs.claude', '"--model=opus"'])).toMatchObject({
    error: undefined,
    writes: [
      ['settings.mutateAgentLaunch', { type: 'arguments', agent: 'claude', value: '--model=opus' }]
    ]
  })
  const env = { type: 'environment-set', agent: 'claude', name: 'MODE', value: 'a' }
  expect(await run(['set', 'agentDefaultEnv.claude.MODE', '"a"'])).toMatchObject({
    error: undefined,
    writes: [['settings.mutateAgentLaunch', env]]
  })
  const bell = { hostNotifications: { terminalBell: true } }
  const stored = () => ({ ...HOST, ...bell })
  expect(await run(['set', 'hostNotifications.terminalBell', 'true'], stored)).toMatchObject({
    error: undefined,
    writes: [['settings.update', bell]]
  })
})

it.each([
  // Each of these reached the host as a success that cleared or changed something else.
  ['agentDefaultArgs', '{"claude":"--verbose"}'],
  ['agentDefaultEnv.claude', '{"MODE":"a"}'],
  ['defaultTuiAgent', '"no-such-agent"'],
  ['disabledTuiAgents', '"claude"'],
  ['worktreeVisibilityDefaults', '{"external":"hide"}'],
  ['hostNotifications', '{"enabled":false}'],
  ['providerAccountOrder', '{}'],
  [
    'workspaceCleanupPolicy',
    JSON.stringify({
      ...HOST.workspaceCleanupPolicy,
      inactive: { enabled: true, afterDays: 30, action: 'archive' }
    })
  ],
  ['visibleTaskProviders', '["linear"]'],
  ['defaultTaskSource', '"jira"'],
  ['nativeChatPermissionMode', '"full-access"'],
  ['deleteChatHistoryWithWorkspace', 'true'],
  ['agentCmdOverrides.claude', '"other"']
])('sends nothing for %s %s', async (key, value) => {
  const { writes, error } = await run(['set', key, value])
  expect(error).toBeTruthy()
  expect(writes).toEqual([])
})

it('takes a smaller value for a setting the host replaces as a whole', async () => {
  const value = { mode: 'auto' }
  const { error, writes } = await run(
    ['set', 'nativeChatPromptSuggestionPredictor', JSON.stringify(value)],
    () => ({ ...HOST, nativeChatPromptSuggestionPredictor: value })
  )
  expect(error).toBeUndefined()
  expect(writes).toEqual([['settings.update', { nativeChatPromptSuggestionPredictor: value }]])
})

it('fails when the host stored something else', async () => {
  const other = () => ({ ...HOST, compactWorktreeCards: false })
  expect((await run(['set', 'compactWorktreeCards', 'true'], other)).error).toContain(
    'compactWorktreeCards = false'
  )
  const order = () => ({ ...HOST, providerAccountOrder: { claude: ['a', 'b'] } })
  expect((await run(['set', 'providerAccountOrder.claude', '["b","a"]'], order)).error).toBeTruthy()
  // Orca sorts this list itself.
  const sorted = () => ({ ...HOST, prBotAuthorOverrides: ['a', 'b'] })
  expect((await run(['set', 'prBotAuthorOverrides', '["b","a"]'], sorted)).error).toBeUndefined()
})
