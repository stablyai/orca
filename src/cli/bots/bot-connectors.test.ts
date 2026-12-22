import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_CONNECTORS_HANDLERS } from './bot-connectors'

async function runOffer(source: string, workspace?: string): Promise<unknown[]> {
  const sent: unknown[] = []
  const call = async (_method: string, params: unknown) => {
    sent.push(params)
    return { result: { offered: true, message: 'ok' } }
  }
  await BOT_CONNECTORS_HANDLERS['bot connectors']({
    flags: new Map<string, string | boolean>([
      ['offer', source],
      ...(workspace === undefined ? [] : [['workspace', workspace] as const])
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offer calls use only client.call.
    client: { call } as never,
    cwd: '/',
    json: true,
    rawArgs: []
  })
  return sent
}

beforeEach(() => {
  vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('orca bot connectors --offer --workspace', () => {
  it('passes --workspace only for github and ignores it for slack, linear, and google', async () => {
    expect(await runOffer('slack', 'acmegroup')).toEqual([
      { callerSessionId: 'session-1', source: 'slack' }
    ])
    expect(await runOffer('linear', 'acme')).toEqual([
      { callerSessionId: 'session-1', source: 'linear' }
    ])
    expect(await runOffer('google', 'acme')).toEqual([
      { callerSessionId: 'session-1', source: 'google' }
    ])
    expect(await runOffer('github', 'acme-org')).toEqual([
      { callerSessionId: 'session-1', source: 'github', workspace: 'acme-org' }
    ])
  })
})
