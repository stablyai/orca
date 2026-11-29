// terminal switch asks the selected host first and falls back to this machine's desktop only when
// a named environment's host did not confirm it.
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { TERMINAL_HANDLERS } from './terminal'

vi.mock('../runtime/pairing/environments', () => ({
  resolveEnvironment: vi.fn(async () => ({ id: 'build-box' }))
}))

const TERMINAL = {
  handle: 'term_scan',
  worktreeId: 'repo::/scan',
  tabId: 'tab',
  leafId: 'leaf'
}

type HostAnswer = boolean | 'error'

function routeCalls(hostAnswer: HostAnswer, desktopAnswer: boolean) {
  const calls: string[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
    this: RuntimeClient,
    method: string
  ) {
    const side = this.isRemote ? 'host' : 'desktop'
    calls.push(`${side} ${method}`)
    const reply = (result: unknown) => ({
      id: method,
      ok: true as const,
      result,
      _meta: { runtimeId: side }
    })
    if (side === 'host' && method === 'terminal.focus') {
      if (hostAnswer === 'error') {
        throw new Error('runtime_unavailable')
      }
      return reply({ focus: { ...TERMINAL, navigated: hostAnswer } })
    }
    if (side === 'host' && method === 'terminal.show') {
      return reply({ terminal: TERMINAL })
    }
    if (side === 'desktop' && method === 'terminal.reveal') {
      return reply({ reveal: { worktreeId: TERMINAL.worktreeId, navigated: desktopAnswer } })
    }
    throw new Error(`unexpected ${side} ${method}`)
  })
  return calls
}

async function runSwitch(client: RuntimeClient): Promise<unknown> {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  await TERMINAL_HANDLERS['terminal switch']({
    client,
    cwd: process.cwd(),
    flags: new Map([['terminal', TERMINAL.handle]]),
    json: true
  })
  return JSON.parse(String(output.mock.lastCall?.[0]))
}

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  // [pairing code, environment, host navigated, desktop navigated, calls, reported navigated]
  ['', 'build-box', true, true, ['host terminal.focus'], true],
  [
    '',
    'build-box',
    false,
    true,
    ['host terminal.focus', 'host terminal.show', 'desktop terminal.reveal'],
    true
  ],
  [
    '',
    'build-box',
    false,
    false,
    ['host terminal.focus', 'host terminal.show', 'desktop terminal.reveal'],
    false
  ],
  // A pairing code names no environment this machine's desktop could reveal it for.
  ['pairing-code', null, false, true, ['host terminal.focus'], false]
] as const)(
  'pairing %j environment %j: host %s, desktop %s',
  async (pairingCode, environment, hostAnswer, desktopAnswer, expectedCalls, navigated) => {
    const calls = routeCalls(hostAnswer, desktopAnswer)
    const client = new RuntimeClient(process.cwd(), undefined, pairingCode || null, environment)
    expect(await runSwitch(client)).toMatchObject({ result: { focus: { navigated } } })
    expect(calls).toEqual(expectedCalls)
  }
)

it('reports a host error without asking the desktop', async () => {
  const calls = routeCalls('error', true)
  const client = new RuntimeClient(process.cwd(), undefined, null, 'build-box')
  await expect(runSwitch(client)).rejects.toThrow('runtime_unavailable')
  expect(calls).toEqual(['host terminal.focus'])
})
