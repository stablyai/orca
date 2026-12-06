import { expect, it, vi } from 'vitest'
import { BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY } from '../../shared/browser/runtime/browser-runtime-capabilities'
import { getBrowserCommandTarget, getScopedBrowserWorktreeSelector } from './browser-command-target'

const FLOATING_SELECTOR = 'id:global-floating-terminal'

function host(capabilities: string[], floatingWorkspaceEnabled?: boolean) {
  const call = vi.fn(async (method: string) =>
    method === 'status.get'
      ? { result: { capabilities, floatingWorkspaceEnabled } }
      : { result: {} }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the target reads only call and environmentSelector
  return { call, client: { call, environmentSelector: null, isRemote: false } as never }
}

const flagsWith = (...entries: [string, string | boolean][]) => new Map(entries)

it('--floating resolves the Floating Workspace without naming a worktree', async () => {
  const { call, client } = host([BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY])

  await expect(
    getScopedBrowserWorktreeSelector(flagsWith(['floating', true]), '/', client)
  ).resolves.toBe(FLOATING_SELECTOR)
  expect(call).toHaveBeenCalledTimes(1)
  expect(call.mock.calls[0]?.[0]).toBe('status.get')
})

it('--floating keeps the workspace check on a --page target', async () => {
  const { call, client } = host([BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY])

  await expect(
    getBrowserCommandTarget(flagsWith(['floating', true], ['page', 'page_1']), '/', client)
  ).resolves.toEqual({ page: 'page_1', worktree: FLOATING_SELECTOR })
  expect(call).toHaveBeenCalledTimes(1)
})

it('--floating and --worktree contradict each other before anything is sent', async () => {
  const { call, client } = host([BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY])

  await expect(
    getScopedBrowserWorktreeSelector(
      flagsWith(['floating', true], ['worktree', 'path:/tmp/app']),
      '/',
      client
    )
  ).rejects.toThrow('--floating already names the Floating Workspace')
  expect(call).not.toHaveBeenCalled()
})

it('a host with the Floating Workspace disabled is refused with the setting to enable', async () => {
  const { call, client } = host([])

  await expect(
    getScopedBrowserWorktreeSelector(flagsWith(['floating', true]), '/', client)
  ).rejects.toThrow('Enable Settings → Floating Workspace')
  expect(call).toHaveBeenCalledTimes(1)
  expect(call.mock.calls[0]?.[0]).toBe('status.get')
})

it('an older host that merely has the setting on is asked to update instead of failing as selector_not_found', async () => {
  const { client } = host(['browser.expect-url.v1'], true)

  await expect(
    getScopedBrowserWorktreeSelector(flagsWith(['floating', true]), '/', client)
  ).rejects.toThrow(
    'This Orca host cannot open Floating Workspace browser tabs yet. Update Orca on it or drop --floating.'
  )
})
