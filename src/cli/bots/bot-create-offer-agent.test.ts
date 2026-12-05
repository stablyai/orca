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

  it('refuses an agent that is not a bot agent before asking the host', async () => {
    const { sent, failure } = await offerOn([BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY], 'gpt')
    expect(sent).toEqual([])
    expect(failure).toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/^--agent is one of: claude, codex/)
    })
  })
})

describe('orca bot create --offer --model / --effort', () => {
  it('sends launch with --model alone to a host that advertises launch support', async () => {
    const { sent, failure } = await offerOn(
      [BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY],
      undefined,
      [['model', 'sonnet']]
    )
    expect(failure).toBeNull()
    expect(sent).toEqual([
      {
        callerSessionId: 'session-1',
        name: 'Design critic',
        purpose: 'Reviews designs.',
        launch: { model: 'sonnet' }
      }
    ])
  })

  it('sends agent and launch with --model and --effort when host advertises both capabilities', async () => {
    const { sent, failure } = await offerOn(
      [BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY, BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY],
      'claude',
      [
        ['model', 'sonnet'],
        ['effort', 'high']
      ]
    )
    expect(failure).toBeNull()
    expect(sent).toEqual([
      {
        callerSessionId: 'session-1',
        name: 'Design critic',
        purpose: 'Reviews designs.',
        agent: 'claude',
        launch: { model: 'sonnet', options: { effort: 'high' } }
      }
    ])
  })

  it('sends nothing to an older host lacking launch capability instead of silently dropping model/effort', async () => {
    const { sent, failure } = await offerOn(
      [BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY],
      undefined,
      [
        ['model', 'sonnet'],
        ['effort', 'high']
      ]
    )
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'incompatible_runtime' })
  })

  it('still works on older hosts when --model and --effort are omitted', async () => {
    const { sent, failure } = await offerOn([], undefined, [])
    expect(failure).toBeNull()
    expect(sent).toEqual([
      {
        callerSessionId: 'session-1',
        name: 'Design critic',
        purpose: 'Reviews designs.'
      }
    ])
  })

  it.each<[string, string | undefined, [string, string | boolean][], RegExp]>([
    ['--effort without --model', undefined, [['effort', 'high']], /--effort requires --model/i],
    ['empty --model', undefined, [['model', '']], /Missing value for --model/i],
    ['whitespace-only --model', undefined, [['model', '   ']], /Missing value for --model/i],
    ['valueless --model', undefined, [['model', true]], /--model requires a value/i],
    [
      'empty --effort',
      undefined,
      [
        ['model', 'sonnet'],
        ['effort', '  ']
      ],
      /Missing value for --effort/i
    ],
    [
      'effort unsupported by claude haiku',
      'claude',
      [
        ['model', 'haiku'],
        ['effort', 'high']
      ],
      /Agent claude model haiku does not support effort high/i
    ],
    [
      'effort unsupported by claude sonnet',
      'claude',
      [
        ['model', 'sonnet'],
        ['effort', 'ultra']
      ],
      /Agent claude model sonnet does not support effort ultra/i
    ],
    [
      'pi bare model without provider/id',
      'pi',
      [['model', 'claude-sonnet-4-5']],
      /Agent pi needs a provider\/id model/i
    ],
    [
      'over-length --effort',
      undefined,
      [
        ['model', 'sonnet'],
        ['effort', 'x'.repeat(100)]
      ],
      /Invalid launch choice/i
    ]
  ])('refuses %s before sending', async (_label, agent, flags, message) => {
    const { sent, failure } = await offerOn(
      [BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY, BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY],
      agent,
      flags
    )
    expect(sent).toEqual([])
    expect(failure).toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(message)
    })
  })
})
