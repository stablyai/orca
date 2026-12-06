import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'

// A detached process (setsid, a systemd unit, an automation precheck) has no terminal to name.
describe('orchestration send --from automation:<id>', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  function setup() {
    vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    vi.stubEnv('ORCA_PANE_KEY', 'tab_other:11111111-1111-4111-8111-111111111111')
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const sent: Record<string, unknown>[] = []
    const calls: string[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      calls.push(method)
      if (method === 'status.get') {
        return {
          id: 'req_status',
          ok: true,
          result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.send') {
        sent.push(JSON.parse(JSON.stringify(params)))
        return {
          id: 'req_send',
          ok: true,
          result: { message: { id: 'msg_1' } },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      // Any terminal lookup: this process has none, and a guess would pick a sibling pane.
      throw new RuntimeClientError('no_active_terminal', 'No active terminal')
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const send = (flags: Record<string, string | boolean>) =>
      dispatchCliCommand(['orchestration', 'send'], {
        flags: new Map<string, string | boolean>(
          Object.entries({ to: 'bot:docs', subject: 'Job done', body: 'exit 0', ...flags })
        ),
        client,
        cwd: '/tmp',
        json: false
      })
    return { send, sent, calls }
  }

  it('sends a status to a bot as that name, with no terminal lookup and no inherited pane', async () => {
    const { send, sent, calls } = setup()
    await send({ from: 'automation:nightly-etl', type: 'status' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      from: 'automation:nightly-etl',
      to: 'bot:docs',
      type: 'status'
    })
    expect(sent[0]).not.toHaveProperty('senderPaneKey')
    expect(calls.filter((method) => method.startsWith('terminal.'))).toEqual([])
  })

  // --on and --on-client may stop at the runtime capability check first; either way nothing is sent.
  it.each([
    ['a handoff', { type: 'handoff' }, /only send --type status/],
    ['a worker_done', { type: 'worker_done', outcome: 'succeeded' }, /only send --type status/],
    ['a Run', { to: 'run:run_1' }, /only mail a bot/],
    ['a terminal', { to: 'term_abc' }, /only mail a bot/],
    ['an interrupt', { interrupt: true }, /cannot be combined/],
    ['a paired server', { on: 'server-1' }, /too old|cannot be combined/],
    ['an empty --on', { on: '' }, /too old|cannot be combined/],
    ['an empty --on-client', { 'on-client': '' }, /too old|cannot be combined/],
    ['a paired computer', { 'on-client': 'laptop' }, /too old|cannot be combined/],
    ['a bad name', { from: 'automation:a b' }, /not a valid automation sender/]
  ])('refuses %s before anything is sent', async (_label, flags, message) => {
    const { send, sent } = setup()
    await expect(send({ from: 'automation:nightly-etl', ...flags })).rejects.toThrow(message)
    expect(sent).toEqual([])
  })

  it('points a terminal-less status to a bot at --from automation:<id> instead of a guess', async () => {
    const { send, sent } = setup()
    await expect(send({ type: 'status' })).rejects.toThrow(/--from automation:<id>/)
    expect(sent).toEqual([])
  })

  it('does not offer it for mail an automation sender may not send', async () => {
    const { send } = setup()
    const error = await send({ type: 'handoff' }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(RuntimeClientError)
    expect(String((error as Error).message)).not.toContain('automation:<id>')
  })
})
