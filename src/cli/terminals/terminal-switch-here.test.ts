import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { formatCommandHelp } from '../discovery/help'
import { findCommandSpec } from '../arguments/args'
import { COMMAND_SPECS } from '../specs'

const localCall = vi.hoisted(() => vi.fn())

vi.mock('../runtime/pairing/environments', () => ({
  resolveEnvironment: vi.fn(async () => ({ id: 'env-test-1' }))
}))
vi.mock('../runtime/client', () => ({
  RuntimeClient: class {
    call = localCall
  }
}))

import { TERMINAL_HANDLERS } from './terminal'

const SHOW = {
  terminal: { worktreeId: 'wt-test', tabId: 'tab-test', leafId: 'leaf-test' }
}

function setup(opts: { remote: boolean; hostNavigated?: boolean }) {
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'terminal.show') {
      return { result: SHOW }
    }
    return {
      result: {
        focus: {
          handle: 'term_test',
          tabId: 'tab-test',
          worktreeId: 'wt-test',
          navigated: params?.navigation === 'host' ? (opts.hostNavigated ?? true) : false
        }
      }
    }
  })
  const logs: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logs.push(line)
  })
  const run = (flags: Record<string, string | boolean>, json = true) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
    TERMINAL_HANDLERS['terminal switch']!({
      flags: new Map(Object.entries({ terminal: 'term_test', ...flags })),
      client: {
        call,
        isRemote: opts.remote,
        userDataPath: '/tmp/test-user-data',
        environmentSelector: opts.remote ? 'test-env' : null
      },
      cwd: '/tmp/test-cwd',
      json
    } as unknown as HandlerContext)
  const focus = () => {
    const out = JSON.parse(logs.at(-1)!)
    return (out.result ?? out).focus
  }
  return { call, run, focus, logs }
}

afterEach(() => {
  vi.restoreAllMocks()
  localCall.mockReset()
})

describe('orca terminal switch --here', () => {
  it('reveals a desktop host terminal on this machine without moving the host window', async () => {
    localCall.mockResolvedValue({ result: { reveal: { navigated: true } } })
    const t = setup({ remote: true, hostNavigated: true })
    await t.run({ here: true })
    expect(t.call).toHaveBeenCalledWith('terminal.focus', {
      terminal: 'term_test',
      navigation: 'caller'
    })
    expect(t.call).not.toHaveBeenCalledWith(
      'terminal.focus',
      expect.objectContaining({ navigation: 'host' })
    )
    expect(localCall).toHaveBeenCalledWith('terminal.reveal', {
      worktreeId: 'wt-test',
      tabId: 'tab-test',
      leafId: 'leaf-test',
      executionHostId: expect.stringContaining('env-test-1')
    })
    expect(t.focus()).toMatchObject({ navigated: true, revealedHere: true })
  })

  it.each([
    [
      'returns navigated:false',
      () => localCall.mockResolvedValue({ result: { reveal: { navigated: false } } })
    ],
    ['throws', () => localCall.mockRejectedValue(new Error('no desktop'))]
  ])(
    'reports a local reveal that %s as not revealed, with no host navigation',
    async (_n, arrange) => {
      arrange()
      const t = setup({ remote: true, hostNavigated: true })
      await t.run({ here: true })
      expect(t.focus()).toMatchObject({ navigated: false, revealedHere: false })
      expect(t.call).not.toHaveBeenCalledWith(
        'terminal.focus',
        expect.objectContaining({ navigation: 'host' })
      )
    }
  )

  it('on this machine own terminal behaves like plain switch plus revealedHere', async () => {
    const t = setup({ remote: false, hostNavigated: true })
    await t.run({ here: true })
    expect(t.call).toHaveBeenCalledWith('terminal.focus', {
      terminal: 'term_test',
      navigation: 'host'
    })
    expect(localCall).not.toHaveBeenCalled()
    expect(t.focus()).toMatchObject({ navigated: true, revealedHere: true })
  })

  it('prints a short human line', async () => {
    localCall.mockResolvedValue({ result: { reveal: { navigated: true } } })
    const t = setup({ remote: true })
    await t.run({ here: true }, false)
    expect(t.logs.at(-1)).toContain('on this machine')
  })
})

describe('orca terminal switch without --here', () => {
  it('keeps the legacy host navigation and no local reveal when the host confirms', async () => {
    const t = setup({ remote: true, hostNavigated: true })
    await t.run({})
    expect(t.call).toHaveBeenCalledWith('terminal.focus', {
      terminal: 'term_test',
      navigation: 'host'
    })
    expect(localCall).not.toHaveBeenCalled()
    expect(t.focus().navigated).toBe(true)
    expect(t.focus()).not.toHaveProperty('revealedHere')
  })

  it('falls back to a local reveal only when the host answers navigated:false', async () => {
    localCall.mockResolvedValue({ result: { reveal: { navigated: true } } })
    const t = setup({ remote: true, hostNavigated: false })
    await t.run({})
    expect(localCall).toHaveBeenCalledTimes(1)
    expect(t.focus()).toMatchObject({ navigated: true })
    expect(t.focus()).not.toHaveProperty('revealedHere')
  })
})

describe('terminal switch --here flag surface', () => {
  const spec = findCommandSpec(COMMAND_SPECS, ['terminal', 'switch'])!

  it('accepts --here as a boolean flag and lists it in help', () => {
    expect(spec.allowedFlags).toContain('here')
    const parsed = parseArgs(
      ['terminal', 'switch', '--here', '--terminal', 'term_test'],
      COMMAND_SPECS.map((s) => s.path),
      COMMAND_SPECS
    )
    expect(parsed.flags.get('here')).toBe(true)
    expect(parsed.flags.get('terminal')).toBe('term_test')
    expect(formatCommandHelp(spec)).toContain('--here')
  })
})
