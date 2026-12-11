import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_TAB_HANDLERS } from './browser-tab'

vi.mock('./browser-command-target', () => ({
  getBrowserCommandTarget: vi.fn(async () => ({})),
  getScopedBrowserWorktreeSelector: vi.fn(async () => undefined)
}))

afterEach(() => {
  vi.restoreAllMocks()
})

function runTabHandler(command: 'tab close' | 'tab create', flagName: string, value?: string) {
  const call = vi.fn(async () => ({ result: { closed: true, browserPageId: 'page_1' } }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const flags = new Map<string, string | boolean>()
  if (value !== undefined) {
    flags.set(flagName, value)
  }
  const run = BROWSER_TAB_HANDLERS[command]({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only call client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  return { run, call }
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
