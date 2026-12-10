import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

// An empty selector used to read as "flag omitted": --parent created a root item, --worktree started
// the worker in the caller's workspace, --on started it on this machine, and --bot acted on the caller's bot.
function clientWithSpy() {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'rt' },
    result: {}
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return { client, call }
}

describe('empty selector flags', () => {
  beforeEach(() => vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, undefined))
  afterEach(() => vi.unstubAllEnvs())

  it.each([
    ['linear create', 'parent', ['linear', 'create'], [['title', 'Follow-up']]],
    ['orchestration task-create', 'parent', ['orchestration', 'task-create'], [['spec', 'x']]],
    ['orchestration worker-start', 'parent', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'worktree', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'on', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['bot new-chat', 'bot', ['bot', 'new-chat'], []],
    ['bot memory forget', 'bot', ['bot', 'memory', 'forget'], [['fact', 'x']]],
    ['bot chats', 'bot', ['bot', 'chats'], []],
    ['bot chats open', 'bot', ['bot', 'chats', 'open'], [['chat', 'c1']]],
    ['bot look-around set', 'bot', ['bot', 'look-around', 'set'], [['off', true]]],
    ['bot tools', 'bot', ['bot', 'tools'], []],
    ['bot tools rm', 'bot', ['bot', 'tools', 'rm'], [['name', 'n']]],
    ['bot work list', 'bot', ['bot', 'work', 'list'], []],
    ['bot item list', 'bot', ['bot', 'item', 'list'], []],
    ['bot item add', 'for', ['bot', 'item', 'add'], [['title', 'Ship']]],
    ['bot item add', 'chat', ['bot', 'item', 'add'], [['title', 'Ship']]],
    ['bot item add', 'status', ['bot', 'item', 'add'], [['title', 'Ship']]],
    ['bot item set', 'title', ['bot', 'item', 'set'], [['id', '5']]],
    ['bot item set', 'status', ['bot', 'item', 'set'], [['id', '5']]],
    [
      'bot item reassign',
      'chat',
      ['bot', 'item', 'reassign'],
      [
        ['id', '5'],
        ['to', 'bot:other']
      ]
    ],
    ['automations trigger-options', 'bot', ['automations', 'trigger-options'], []],
    ['automations create', 'bot', ['automations', 'create'], [['trigger', 'daily']]],
    [
      'cookie set',
      'domain',
      ['cookie', 'set'],
      [
        ['name', 'n'],
        ['value', 'v']
      ]
    ],
    ['cookie delete', 'domain', ['cookie', 'delete'], [['name', 'n']]],
    ['cookie delete', 'url', ['cookie', 'delete'], [['name', 'n']]]
  ] as const)('%s rejects an empty --%s', async (_name, flag, path, base) => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([...base, [flag, '']])
    await expect(dispatch([...path], { flags, client, cwd: '/tmp', json: true })).rejects.toThrow(
      `Missing value for --${flag}`
    )
    expect(call).not.toHaveBeenCalled()
  })

  it("bot new-chat without --bot still resets the caller's own chat", async () => {
    const { client, call } = clientWithSpy()
    await dispatch(['bot', 'new-chat'], { flags: new Map(), client, cwd: '/tmp', json: true })
    expect(call.mock.calls).toEqual([['bots.chat.reset', {}]])
  })

  it('keeps empty --description and --done-means clearing and omitted optional flags on bot item writes', async () => {
    const { client, call } = clientWithSpy()
    await dispatch(['bot', 'item', 'add'], {
      flags: new Map<string, string | boolean>([
        ['title', 'Ship'],
        ['description', '']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
    await dispatch(['bot', 'item', 'set'], {
      flags: new Map<string, string | boolean>([
        ['id', '5'],
        ['done-means', '']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
    expect(call.mock.calls).toEqual([
      ['bots.items.add', { title: 'Ship', description: '' }],
      ['bots.items.set', { item: '5', doneMeans: '' }]
    ])
  })
})
