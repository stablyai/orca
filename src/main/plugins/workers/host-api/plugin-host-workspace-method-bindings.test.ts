// Without a window, as in headless serve, workspace.open still has to navigate through the runtime.
import { expect, it, vi } from 'vitest'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'
import { PLUGIN_WORKSPACE_ACTION_HANDLERS } from './plugin-host-workspace-method-bindings'

const WORKSPACE = 'repo::/scan'

/** The runtime method each call reached, in order. */
function runtimeSpy() {
  const calls: string[] = []
  const rpc: PluginRuntimeRpc = async (method) => {
    calls.push(method)
    return { worktreeId: WORKSPACE }
  }
  return { calls, rpc }
}

function context(services: Record<string, unknown>): PluginHostMethodContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspace.open reads only these services and the active scope.
  return {
    pluginId: 'p',
    surface: 'worker',
    services,
    scope: { assertActive: () => {} }
  } as unknown as PluginHostMethodContext
}

function open(services: Record<string, unknown>) {
  const prepared = PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.open'].prepare({
    workspaceId: WORKSPACE
  })
  if (!prepared.ok) {
    throw new Error(prepared.issue)
  }
  return prepared.execute(context(services))
}

it('navigates through the runtime when this host has no window', async () => {
  const runtime = runtimeSpy()

  await expect(open({ runtimeRpc: runtime.rpc })).resolves.toEqual({ value: { opened: true } })
  expect(runtime.calls).toEqual(['worktree.activate'])
})

it('navigates through the runtime when the desktop has no window open', async () => {
  // macOS keeps running after its last window closes, so the renderer binding answers nothing.
  const runtime = runtimeSpy()
  const renderer = {
    openLocalWorkspace: vi.fn(async () => false),
    openFolderWorkspace: vi.fn(),
    openFile: vi.fn(),
    runAction: vi.fn()
  }

  await expect(open({ runtimeRpc: runtime.rpc, renderer })).resolves.toEqual({
    value: { opened: true }
  })
  expect(runtime.calls).toEqual(['worktree.activate'])
})

it('asks the window first, and keeps the runtime for a workspace another host runs', async () => {
  const runtime = runtimeSpy()
  const openLocalWorkspace = vi.fn(async () => false)
  const renderer = {
    openLocalWorkspace,
    openFolderWorkspace: vi.fn(),
    openFile: vi.fn(),
    runAction: vi.fn()
  }

  await expect(open({ runtimeRpc: runtime.rpc, renderer })).resolves.toEqual({
    value: { opened: true }
  })
  expect(openLocalWorkspace).toHaveBeenCalledWith(WORKSPACE)
  expect(runtime.calls).toEqual(['worktree.activate'])
})

it('shows it in the window alone when that window runs it', async () => {
  const runtime = runtimeSpy()
  const renderer = {
    openLocalWorkspace: vi.fn(async () => true),
    openFolderWorkspace: vi.fn(),
    openFile: vi.fn(),
    runAction: vi.fn()
  }

  await expect(open({ runtimeRpc: runtime.rpc, renderer })).resolves.toEqual({
    value: { opened: true }
  })
  expect(runtime.calls).toEqual([])
})
