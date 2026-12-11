import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import type { RuntimeRequestSelection } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { BOT_CREATE_HANDLERS } from './bot-create'

/** `orca bot create --offer --agent …` against a host advertising `capabilities`; what it sent, if anything. */
async function offerOn(
  capabilities: string[],
  agent?: string,
  extraFlags: [string, string | boolean][] = []
) {
  const sent: unknown[] = []
  const call = async (
    _method: string,
    params: unknown,
    options?: { requestSelection?: RuntimeRequestSelection }
  ) => {
    // As the transport does: the host's status picks what goes out, or refuses before anything does.
    sent.push(options?.requestSelection?.paramsForStatus({ capabilities }) ?? params)
    return { result: { offered: true, message: 'ok' } }
  }
  const failure = await BOT_CREATE_HANDLERS['bot create']({
    flags: new Map<string, string | boolean>([
      ['offer', true],
      ['name', 'Design critic'],
      ['purpose', 'Reviews designs.'],
      ...(agent === undefined ? [] : [['agent', agent] as const]),
      ...extraFlags
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an offer without --worktree uses only client.call.
    client: { call } as never,
    cwd: '/',
    json: true,
    rawArgs: []
  }).then(
    () => null,
    (error: unknown) => error
  )
  return { sent, failure }
}

beforeEach(() => {
  vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

describe('orca bot create --offer --on', () => {
  it('sends the selector to the proposing runtime only after capability negotiation', async () => {
    const { sent, failure } = await offerOn(['bots.create-offer-destination.v1'], undefined, [
      ['on', 'Saved server']
    ])
    expect(failure).toBeNull()
    expect(sent).toEqual([
      {
        callerSessionId: 'session-1',
        name: 'Design critic',
        purpose: 'Reviews designs.',
        on: 'Saved server'
      }
    ])
  })

  it('sends nothing to a proposing runtime that would drop the selector', async () => {
    const { sent, failure } = await offerOn([], undefined, [['on', 'Saved server']])
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'incompatible_runtime' })
  })

  it.each<[string, [string, string][]]>([
    ['an empty selector', [['on', '']]],
    ['a whitespace-only selector', [['on', '   ']]],
    [
      'source worktrees with a destination',
      [
        ['on', 'Saved server'],
        ['worktree', 'id:source-worktree']
      ]
    ]
  ])('refuses %s before sending', async (_description, flags) => {
    const { sent, failure } = await offerOn(['bots.create-offer-destination.v1'], undefined, flags)
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'invalid_argument' })
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('orca bot create --offer --agent', () => {
  it('sends the agent to a host that keeps it on the card', async () => {
    const { sent, failure } = await offerOn([BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY], 'claude')
    expect(failure).toBeNull()
    expect(sent).toEqual([expect.objectContaining({ agent: 'claude', name: 'Design critic' })])
  })

  it('sends nothing to an older host, which would drop the agent and make the card on the caller’s', async () => {
    const { sent, failure } = await offerOn([], 'claude')
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'incompatible_runtime' })
  })

  it.each([
    ['an unknown agent', 'gpt'],
    ['an empty agent', '']
  ])('refuses %s before asking the host', async (_description, value) => {
    const { sent, failure } = await offerOn([BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY], value)
    expect(sent).toEqual([])
    expect(failure).toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/^--agent is one of: claude, codex/)
    })
  })
})

describe('orca bot create --offer --template and --worktree', () => {
  it('refuses an empty --template instead of dropping it', async () => {
    const { sent, failure } = await offerOn([], undefined, [['template', '']])
    expect(sent).toEqual([])
    expect(failure).toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/^--template is one of:/)
    })
  })

  it.each([
    ['an empty --worktree', ''],
    ['a whitespace-only --worktree', '   '],
    ['a trailing empty --worktree', 'id:source-worktree\u0000']
  ])('refuses %s before sending', async (_description, value) => {
    const { sent, failure } = await offerOn([], undefined, [['worktree', value]])
    expect(sent).toEqual([])
    expect(failure).toMatchObject({
      code: 'invalid_argument',
      message: 'Missing value for --worktree'
    })
  })
})

describe('orca bot create --offer --model and --effort', () => {
  it('sends the launch only when the proposing host can keep it', async () => {
    const flags: [string, string][] = [
      ['model', 'gpt-5.4'],
      ['effort', 'high']
    ]
    const old = await offerOn([BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY], undefined, flags)
    expect(old.failure).toMatchObject({ code: 'incompatible_runtime' })
    expect(old.sent).toEqual([])
    const current = await offerOn([BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY], undefined, flags)
    expect(current.failure).toBeNull()
    expect(current.sent).toEqual([
      {
        callerSessionId: 'session-1',
        name: 'Design critic',
        purpose: 'Reviews designs.',
        launch: { model: 'gpt-5.4', options: { effort: 'high' } }
      }
    ])
  })

  it('uses the Pi provider/id validation from the shared launch helper', async () => {
    const { sent, failure } = await offerOn(
      [BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY, BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY],
      'pi',
      [['model', 'gpt-5.4']]
    )
    expect(sent).toEqual([])
    expect(failure).toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('needs a provider/id model')
    })
  })
})
