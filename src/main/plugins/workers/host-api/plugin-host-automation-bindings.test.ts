import { isDeepStrictEqual } from 'node:util'
import { expect, it, vi } from 'vitest'
import type { PluginConfirmationSubject } from '../../consent/plugin-confirmation-subject'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import type { PluginHostServices } from './plugin-host-method-bindings'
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
  await expect(prepared.ok ? prepared.execute(ctx) : null).rejects.toMatchObject({
    code: 'not_permitted'
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(runtimeRpc.mock.calls.map(([method]) => method)).toEqual(['automation.show'])
})

const unusedServices: PluginHostServices = {
  resolveActiveWorktreeContext: async () => null,
  listWorktreeTerminals: async () => [],
  listAgentStatuses: () => [],
  sendTerminalText: async () => ({ accepted: false }),
  dismissPluginNotification: () => undefined,
  dispatchPluginNotification: async () => ({ delivered: false }),
  storage: {
    get: () => undefined,
    set: () => ({ ok: true }),
    delete: () => {},
    keys: () => []
  },
  secrets: {
    get: () => ({ ok: true, value: null }),
    set: () => ({ ok: true }),
    delete: () => {},
    protection: () => 'unavailable'
  },
  settings: { getAll: () => ({}), set: () => ({ ok: true }) }
}

it('names the folder workspace in the question, without characters that reorder text', async () => {
  const automation = {
    id: 'bot-automation',
    name: 'Nightly notes',
    prompt: 'Summarize the notes',
    agentId: 'claude',
    projectId: '',
    workspaceMode: 'existing',
    workspaceId: 'folder:folder-docs',
    rrule: 'FREQ=DAILY',
    timezone: 'UTC',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 1
  }
  const asked: PluginConfirmationSubject[] = []
  let savedName = ''
  const services: PluginHostServices = {
    ...unusedServices,
    runtimeRpc: async (method, params) => {
      if (method === 'automation.show') {
        return { automation }
      }
      if (method === 'repo.list') {
        return { repos: [] }
      }
      if (method === 'folderWorkspace.show') {
        const found = isDeepStrictEqual(params, { folderWorkspaceId: 'folder-docs' })
        return { folderWorkspace: found ? { id: 'folder-docs', name: savedName } : null }
      }
      throw new Error(`unexpected ${method}`)
    },
    confirm: async (_pluginId, subject) => {
      asked.push(subject)
      return 'cancelled'
    }
  }

  const prepared = PLUGIN_AUTOMATION_HANDLERS['automation.delete'].prepare({
    automationId: 'bot-automation'
  })
  for (const name of ['Docs', '\u202eDocs\u2066', '\u202e']) {
    savedName = name
    await (prepared.ok
      ? prepared.execute({
          pluginId: 'p',
          surface: 'worker',
          services,
          scope: UNSCOPED_PLUGIN_HOST_CALL
        } satisfies PluginHostMethodContext)
      : null)
  }

  expect(asked.map((subject) => subject.automation.workspace)).toEqual([
    'Docs',
    'Docs',
    'folder:folder-docs'
  ])
})
