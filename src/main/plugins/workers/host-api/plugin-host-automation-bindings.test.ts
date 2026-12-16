import { expect, it, vi } from 'vitest'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { PLUGIN_AUTOMATION_HANDLERS } from './plugin-host-automation-bindings'

it('refuses editing a group room seat automation without asking the person', async () => {
  const automation = {
    id: 'seat-1',
    name: 'Room standup',
    prompt: 'Post the standup',
    agentId: 'claude',
    projectId: '',
    workspaceMode: 'existing',
    workspaceId: 'folder:folder-b',
    rrule: 'FREQ=DAILY',
    timezone: 'UTC',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 1,
    createdBy: { kind: 'desktop' },
    bot: { botId: 'bot-b', runsIn: 'chat', chat: { sessionId: 'bot-group-member-seat-b' } }
  }
  const runtimeRpc = vi.fn(async (method: string) => {
    if (method === 'automation.show') {
      return { automation }
    }
    throw new Error(`unexpected ${method}`)
  })
  const confirm = vi.fn(async (): Promise<'allowed'> => 'allowed')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation.update reads only these services and the active scope.
  const ctx = {
    pluginId: 'p',
    surface: 'worker',
    services: { runtimeRpc, confirm },
    scope: { assertActive: () => {} }
  } as unknown as PluginHostMethodContext

  const prepared = PLUGIN_AUTOMATION_HANDLERS['automation.update'].prepare({
    automationId: 'seat-1',
    prompt: 'Post as the owner'
  })
  expect(prepared.ok).toBe(true)
  await expect(prepared.ok ? prepared.admit(ctx).execute() : null).rejects.toMatchObject({
    code: 'not_permitted'
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['automation.show'])
})
