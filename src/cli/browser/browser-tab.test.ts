import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_TAB_HANDLERS } from './browser-tab'

vi.mock('./browser-command-target', () => ({
  getBrowserCommandTarget: vi.fn(async () => ({})),
  getScopedBrowserWorktreeSelector: vi.fn(async () => undefined)
}))

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

function runTabHandler(
  command: 'tab close' | 'tab create',
  flagName: string,
  value?: string,
  {
    result = { closed: true, browserPageId: 'page_1' },
    json = false
  }: { result?: { closed: boolean; browserPageId?: string }; json?: boolean } = {}
) {
  const response = { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } }
  const call = vi.fn(async () => response)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const flags = new Map<string, string | boolean>()
  if (value !== undefined) {
    flags.set(flagName, value)
  }
  const run = BROWSER_TAB_HANDLERS[command]({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only call client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json
  })
  const output = () => log.mock.calls.map((args) => String(args[0])).join('\n')
  return { run, call, output, response }
}

it('refuses an explicitly empty --index instead of closing the active tab', async () => {
  const { run, call } = runTabHandler('tab close', 'index', '')
  await expect(run).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(call).not.toHaveBeenCalled()
})

it('still closes the current tab when --index is omitted', async () => {
  const { run, call } = runTabHandler('tab close', 'index')
  await run
  expect(call).toHaveBeenCalledTimes(1)
})

it('refuses an explicitly empty --profile instead of creating the tab in the default profile', async () => {
  const { run, call } = runTabHandler('tab create', 'profile', '')
  await expect(run).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(call).not.toHaveBeenCalled()
})

it('still creates the tab in the default profile when --profile is omitted', async () => {
  const { run, call } = runTabHandler('tab create', 'profile')
  await run
  expect(call).toHaveBeenCalledWith(
    'browser.tabCreate',
    expect.objectContaining({ profileId: undefined }),
    expect.anything()
  )
})

const NO_TAB_CLOSED = { result: { closed: false } }

it('exits non-zero from tab close without claiming a close when the host closed no tab', async () => {
  const { run, output } = runTabHandler('tab close', 'index', undefined, NO_TAB_CLOSED)
  await run

  expect(process.exitCode).toBe(1)
  expect(output()).not.toContain('Tab closed')
})

it('keeps the tab close --json envelope unchanged when the host closed no tab', async () => {
  const { run, output, response } = runTabHandler('tab close', 'index', undefined, {
    ...NO_TAB_CLOSED,
    json: true
  })
  await run

  expect(process.exitCode).toBe(1)
  expect(JSON.parse(output())).toEqual(response)
})
