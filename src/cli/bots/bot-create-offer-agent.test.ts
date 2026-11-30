import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import type { RuntimeRequestSelection } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { BOT_CREATE_HANDLERS } from './bot-create'

/** `orca bot create --offer --agent …` against a host advertising `capabilities`; what it sent, if anything. */
async function offerOn(capabilities: string[], agent: string) {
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
      ['agent', agent]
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
    expect(failure).toMatchObject({ code: 'invalid_argument' })
    expect(String((failure as Error).message)).toMatch(/^--agent is one of: claude, codex/)
  })
})
