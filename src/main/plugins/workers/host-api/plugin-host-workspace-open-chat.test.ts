import { expect, it, vi } from 'vitest'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { PLUGIN_WORKSPACE_ACTION_HANDLERS } from './plugin-host-workspace-method-bindings'

const open = PLUGIN_WORKSPACE_ACTION_HANDLERS['workspace.open']

function context() {
  // How the runtime answers for a workspace only a paired computer lists.
  const runtimeRpc = vi.fn(async () => {
    throw new Error('selector_not_found')
  })
  const movedTo = vi.fn(async () => null)
  const openChat = vi.fn(async (chat: { messageId?: string }) =>
    chat.messageId ? 'not_found' : undefined
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspace.open reads only these services and the active scope.
  const ctx = {
    pluginId: 'p',
    surface: 'worker',
    services: { runtimeRpc, renderer: { openChat }, wslHosts: { list: async () => [], movedTo } },
    scope: { assertActive: () => {} }
  } as unknown as PluginHostMethodContext
  return { ctx, runtimeRpc, openChat }
}

it('opens the named chat and says what became of the message', async () => {
  const { ctx, runtimeRpc, openChat } = context()
  const call = open.prepare({ workspaceId: 'folder:f', sessionId: 's', messageId: 'm' })
  expect(call.ok && (await call.execute(ctx))).toEqual({
    value: { opened: true, message: 'not_found' }
  })
  const chat = open.prepare({ workspaceId: 'folder:f', sessionId: 's' })
  expect(chat.ok && (await chat.execute(ctx))).toEqual({ value: { opened: true } })
  expect(openChat).toHaveBeenCalledTimes(2)
  expect(runtimeRpc).not.toHaveBeenCalled()
})

it("opens a paired computer's chat, whose workspace this one does not list", async () => {
  const { ctx, openChat } = context()
  const call = open.prepare({ workspaceId: 'identity:wt2:env-1:uuid-1', sessionId: 's' })
  expect(call.ok && (await call.execute(ctx))).toEqual({ value: { opened: true } })
  expect(openChat).toHaveBeenCalledWith(
    { workspaceId: 'identity:wt2:env-1:uuid-1', sessionId: 's' },
    []
  )
})

it('refuses a message without its chat instead of opening the workspace', async () => {
  const { ctx, runtimeRpc, openChat } = context()
  const call = open.prepare({ workspaceId: 'repo::/w', messageId: 'm' })
  await expect(call.ok ? call.execute(ctx) : null).rejects.toMatchObject({ code: 'invalid_params' })
  expect(openChat).not.toHaveBeenCalled()
  expect(runtimeRpc).not.toHaveBeenCalled()
})
