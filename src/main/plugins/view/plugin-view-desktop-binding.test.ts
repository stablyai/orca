import { afterEach, expect, it, vi } from 'vitest'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { setPluginFrameGuestLogSink } from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import type { PluginService } from '../plugin-service'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from './plugin-host-renderer-actions'
import { bindPluginDesktopViews } from './plugin-view-desktop-binding'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'

vi.mock('../../window/app-window-registry', () => ({
  appWindowByKey: (key: string) => ({ trust: 'full', window: { webContents: { key } } }),
  isAppWindowRendererCrashed: () => false
}))
vi.mock('../../window/activation/focus-existing-window', () => ({ safelyRevealWindow: vi.fn() }))
vi.mock('./plugin-view-renderer-relay', () => ({
  requestPluginViewFromRenderer: vi.fn(async () => ({ requestId: 'r', ok: true }))
}))

afterEach(() => {
  setPluginHostRendererRequest(null)
  setPluginViewForRpc(null)
  setPluginFrameGuestLogSink(null)
  vi.restoreAllMocks()
})

it('tells a plugin whether trying a failed chat again can help', async () => {
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening a chat calls no plugin service method.
  bindPluginDesktopViews(false, {} as PluginService, () => null, runtime)
  const failing = async (code: string) => {
    const reply = { requestId: 'r', ok: false, code, message: 'why' } as const
    vi.mocked(requestPluginViewFromRenderer).mockResolvedValueOnce(reply)
    const chat = { workspaceId: 'repo-1::/work/a', sessionId: 'chat-1' }
    return getPluginHostRendererActions('p', UNSCOPED_PLUGIN_HOST_CALL)!
      .openChat(chat, null)
      .catch((error: unknown) => error)
  }
  expect(await failing('chat_retry')).toMatchObject({ code: 'unavailable' })
  expect(await failing('chat_refused')).toMatchObject({ code: 'not_permitted' })
  expect(await failing('chat_gone')).toMatchObject({ code: 'action_failed' })
})

it('asks the window that holds the chat, for the workspace ids plugins are given', async () => {
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  const listed = { id: 'repo-1::/work/a', host: 'runtime:env-1' as const }
  const { catalog, window } = runtime.parts
  const held = catalog.resolveWorkspaceIdentity(listed.id, listed.host)
  vi.spyOn(window.windowOwnership, 'hasNonMainOwners').mockReturnValue(true)
  vi.spyOn(window.windowOwnership.groups, 'ownerOfTab').mockImplementation((workspace, tabId) =>
    JSON.stringify(workspace) === JSON.stringify(held) &&
    tabId === structuredAgentSessionTabId('chat-1')
      ? 'second'
      : 'main'
  )
  let published = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only these fields of a listed workspace.
  vi.spyOn(catalog, 'peekPublishedWorkspaceFileTarget').mockImplementation(((request: {
    workspaceId?: string
  }) =>
    !published
      ? undefined
      : request.workspaceId === 'identity:wt2:env-1:uuid-1'
        ? { worktree: { id: listed.id }, executionHostId: listed.host, relativePath: '' }
        : null) as never)
  // A change while it looks can drop the list again, so its own answer is what counts.
  const lookUp = vi
    .spyOn(catalog, 'showManagedWorktree')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding reads only the id and host.
    .mockResolvedValue({ id: listed.id, hostId: listed.host } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening a chat calls no plugin service method.
  bindPluginDesktopViews(false, {} as PluginService, () => null, runtime)
  const open = (workspaceId: string) =>
    getPluginHostRendererActions('p', UNSCOPED_PLUGIN_HOST_CALL)!.openChat(
      { workspaceId, sessionId: 'chat-1' },
      null
    )

  await open('identity:wt2:env-1:uuid-1')
  expect(vi.mocked(requestPluginViewFromRenderer).mock.lastCall![0]).toEqual({ key: 'second' })
  expect(lookUp).not.toHaveBeenCalled()
  await open('repo-9::/unlisted')
  expect(vi.mocked(requestPluginViewFromRenderer).mock.lastCall![0]).toEqual({ key: 'main' })

  // A rename drops the published list.
  published = false
  await open('identity:wt2:env-1:uuid-1')
  expect(vi.mocked(requestPluginViewFromRenderer).mock.lastCall![0]).toEqual({ key: 'second' })
})
