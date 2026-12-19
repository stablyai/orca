import { expect, it, vi } from 'vitest'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { PLUGIN_AUTOMATION_HANDLERS } from './plugin-host-automation-bindings'
import { bindPluginHostServices } from './plugin-host-service-bindings'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'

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
  await expect(prepared.ok ? prepared.execute(ctx) : null).rejects.toMatchObject({
    code: 'not_permitted'
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['automation.show'])
})

it('attributes bot automations in automation.list and skips bots.list for person-only automations', async () => {
  const baseAutomation = {
    prompt: 'Check status',
    agentId: 'claude',
    projectId: '',
    workspaceMode: 'existing',
    workspaceId: null,
    rrule: 'FREQ=DAILY',
    timezone: 'UTC',
    enabled: true,
    nextRunAt: 100,
    createdBy: { kind: 'desktop' }
  }

  const runtimeRpc = vi.fn(async (method: string) => {
    if (method === 'automation.list') {
      return {
        automations: [
          {
            ...baseAutomation,
            id: 'auto-bot',
            name: 'Bot triage',
            bot: { botId: 'bot-1', runsIn: 'home' }
          },
          {
            ...baseAutomation,
            id: 'auto-unknown-bot',
            name: 'Missing bot',
            bot: { botId: 'bot-missing', runsIn: 'home' }
          },
          {
            ...baseAutomation,
            id: 'auto-person',
            name: 'My reminder'
          }
        ]
      }
    }
    if (method === 'bots.list') {
      return { bots: [{ id: 'bot-1', name: 'Triage Bot' }] }
    }
    throw new Error(`unexpected ${method}`)
  })

  const makeCtx = (callRuntime: PluginRuntimeRpc): PluginHostMethodContext => ({
    pluginId: 'p',
    surface: 'worker',
    services: bindPluginHostServices({
      delegate: {
        resolveActiveWorktreeContext: async () => null,
        listTerminals: async () => ({ terminals: [] }),
        sendTerminal: async () => ({ accepted: true }),
        dispatchPluginNotification: async () => ({ delivered: true }),
        callRuntime
      },
      pluginsDataDir: '/tmp/unused-plugins'
    }),
    scope: UNSCOPED_PLUGIN_HOST_CALL
  })

  const prepared = PLUGIN_AUTOMATION_HANDLERS['automation.list'].prepare(undefined)
  expect(prepared.ok).toBe(true)
  const listed = prepared.ok ? await prepared.execute(makeCtx(runtimeRpc)) : null
  expect(listed?.value).toMatchObject({
    automations: [
      { id: 'auto-bot', bot: { id: 'bot-1', name: 'Triage Bot' } },
      { id: 'auto-unknown-bot', bot: { id: 'bot-missing', name: '' } },
      { id: 'auto-person', bot: null }
    ]
  })
  expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['automation.list', 'bots.list'])

  const personOnlyRpc = vi.fn(async (method: string) => {
    if (method === 'automation.list') {
      return { automations: [{ ...baseAutomation, id: 'auto-person', name: 'My reminder' }] }
    }
    throw new Error(`unexpected ${method}`)
  })

  const personListed = prepared.ok ? await prepared.execute(makeCtx(personOnlyRpc)) : null
  expect(personListed?.value).toMatchObject({
    automations: [{ id: 'auto-person', bot: null }]
  })
  expect(personOnlyRpc.mock.calls.map(([method]) => method)).toEqual(['automation.list'])
})
