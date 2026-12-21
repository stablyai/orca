import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makeTestBot } from '../../../bots/bot.test-fixture'

const NOW = Date.parse('2026-12-01T09:00:00Z')
const BASE_INPUT = {
  name: 'Daily check',
  prompt: 'Check status',
  agentId: 'claude' as const,
  rrule: '0 9 * * *',
  dtstart: NOW
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-surface-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function setupRuntime(agentDefaultSurface: 'chat' | 'terminal') {
  const store = createStore()
  store.updateSettings({ agentDefaultSurface, botsEnabled: true })
  store.addRepo({
    id: 'local-repo',
    path: '/tmp/local-repo',
    displayName: 'Local',
    badgeColor: '#fff',
    addedAt: 1
  })
  store.addSshTarget({
    id: 'ssh-1',
    label: 'Remote box',
    host: 'example.test',
    port: 22,
    username: 'dev'
  })
  store.addRepo({
    id: 'ssh-repo',
    path: '/remote/repo',
    displayName: 'Remote',
    badgeColor: '#fff',
    addedAt: 2,
    connectionId: 'ssh-1'
  })
  const runtime = new OrcaRuntimeService(store)
  return { store, runtime }
}

describe('default automation launch surface on create', () => {
  it('saves chat for a new local repo automation with no surface when the setting is Chat', async () => {
    const { runtime } = setupRuntime('chat')
    vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })

    const created = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:local-repo'
    })
    expect(created.surface).toBe('chat')

    // Empty extraAgentArgs (as sent by clients with a text field) still resolves the default surface.
    const withEmptyExtras = await runtime.createAutomation({
      ...BASE_INPUT,
      name: 'From phone',
      repo: 'id:local-repo',
      extraAgentArgs: ''
    })
    expect(withEmptyExtras.surface).toBe('chat')
  })

  it('saves terminal for a new SSH repo automation with no surface when the setting is Chat', async () => {
    const { runtime } = setupRuntime('chat')

    const created = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:ssh-repo'
    })
    expect(created.surface).toBe('terminal')
  })

  it('keeps an explicit terminal surface, terminal arguments, Terminal default, and bot automations on their own surface', async () => {
    const { store, runtime } = setupRuntime('chat')
    const supportSpy = vi
      .spyOn(runtime, 'getStructuredAgentSessionCreateSupport')
      .mockResolvedValue({ supported: true })

    const explicitTerminal = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:local-repo',
      launchSetupPatch: { surface: 'terminal' }
    })
    expect(explicitTerminal.surface).toBe('terminal')
    expect(supportSpy).not.toHaveBeenCalled()

    const withArgs = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:local-repo',
      extraAgentArgs: '--model opus'
    })
    expect(withArgs.surface).toBeUndefined()
    expect(withArgs.extraAgentArgs).toBe('--model opus')

    store.updateSettings({ agentDefaultSurface: 'terminal' })
    const terminalDefault = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:local-repo'
    })
    expect(terminalDefault.surface).toBe('terminal')

    store.updateSettings({ agentDefaultSurface: 'chat' })
    const bot = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'folder-1',
      chatSessionId: 'chat-1'
    })
    vi.spyOn(store, 'getBots').mockReturnValue([bot])
    const botAutomation = await runtime.createAutomation({
      ...BASE_INPUT,
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    expect(botAutomation.surface).toBeUndefined()
    expect(supportSpy).not.toHaveBeenCalled()
  })
})
