import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { runComputerWait } from './computer-wait-command'

vi.mock('../runtime/client', () => ({ RuntimeClient: class {} }))

afterEach(() => vi.unstubAllEnvs())

function timeoutSteps(
  flags: [string, string][]
): Promise<{ code?: string; data?: { nextSteps?: string[] } } | undefined> {
  const call = vi.fn().mockResolvedValue({
    id: '1',
    ok: true,
    result: { app: {}, windows: [] },
    _meta: { runtimeId: 'host' }
  })
  const context: HandlerContext = {
    flags: new Map<string, string | boolean>([
      ['window-title', 'Settings'],
      ['app', 'Demo'],
      ['timeout', '1'],
      ...flags
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: '/',
    json: true
  }
  return runComputerWait(context).then(
    () => undefined,
    (error: { code?: string; data?: { nextSteps?: string[] } }) => error
  )
}

describe('computer wait timeout recovery', () => {
  it('keeps an explicit paired server in the follow-up command', async () => {
    const error = await timeoutSteps([['environment', 'build-server']])
    expect(error?.code).toBe('wait_timeout')
    expect(error?.data?.nextSteps?.[0]).toContain(
      'orca computer get-app-state --app <app> --json --environment build-server'
    )
  })

  it('pins local when the ambient environment would route the follow-up away', async () => {
    vi.stubEnv('ORCA_ENVIRONMENT', 'build-server')
    const error = await timeoutSteps([['environment', 'local']])
    expect(error?.data?.nextSteps?.[0]).toContain(
      'orca computer get-app-state --app <app> --json --environment local'
    )
  })

  it('does not add a server flag when the host was not chosen explicitly', async () => {
    const error = await timeoutSteps([])
    expect(error?.data?.nextSteps?.[0]).toContain('--json` to see')
  })
})
