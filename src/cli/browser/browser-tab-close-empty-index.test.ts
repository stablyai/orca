import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_TAB_HANDLERS } from './browser-tab'

vi.mock('./browser-command-target', () => ({
  getBrowserCommandTarget: vi.fn(async () => ({}))
}))

afterEach(() => {
  vi.restoreAllMocks()
})

function closeTab(index?: string) {
  const call = vi.fn(async () => ({ result: { closed: true } }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const flags = new Map<string, string | boolean>()
  if (index !== undefined) {
    flags.set('index', index)
  }
  const run = BROWSER_TAB_HANDLERS['tab close']({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  return { run, call }
}

// An empty --index means an unset variable, not "the current tab": the host closes browserTabCurrent.
it('refuses an explicitly empty --index instead of closing the active tab', async () => {
  const { run, call } = closeTab('')
  await expect(run).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(call).not.toHaveBeenCalled()
})

it('still closes the current tab when --index is omitted', async () => {
  const { run, call } = closeTab()
  await run
  expect(call).toHaveBeenCalledTimes(1)
})
