import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function setupRuntime(agentDefaultSurface: 'chat' | 'terminal') {
  const store = createStore()
  store.updateSettings({
    agentDefaultSurface,
    botsEnabled: true,
    agentCmdOverrides: { claude: process.execPath }
  })
  store.addRepo({
    id: 'local-repo',
    path: testState.dir,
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

  it('saves chat for a local workspace with a same-id SSH workspace', async () => {
    const { store, runtime } = setupRuntime('chat')
    const path = testState.dir
    await promisify(execFile)('git', ['init', '-q', path])
    store.addRepo({
      id: 'local-repo',
      path,
      displayName: 'SSH twin',
      badgeColor: '#fff',
      addedAt: 3,
      connectionId: 'ssh-1'
    })
    const workspaceId = composeWorktreeId('local-repo', path)
    store.setWorktreeMeta(hostWorktreeTarget({ id: workspaceId, hostId: 'ssh:ssh-1' }), {})

    const created = await runtime.createAutomation({
      ...BASE_INPUT,
      workspace: `id:${workspaceId}`,
      runContext: {
        kind: 'workspace-run',
        hostId: 'local',
        repoId: 'local-repo',
        path,
        projectId: 'local-repo',
        projectHostSetupId: 'local-setup'
      }
    })
    expect(created.surface).toBe('chat')
  })

  it('saves chat when a patch clears its copied arguments', async () => {
    const { runtime } = setupRuntime('chat')
    const created = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:local-repo',
      launchSetupPatch: {
        copy: { agentArgs: '--model opus' },
        arguments: { kind: 'inherit' }
      }
    })
    expect(created.surface).toBe('chat')
    expect(created.agentArgs).toBeUndefined()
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
    const explicitTerminal = await runtime.createAutomation({
      ...BASE_INPUT,
      repo: 'id:local-repo',
      launchSetupPatch: { surface: 'terminal' }
    })
    expect(explicitTerminal.surface).toBe('terminal')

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
    store.saveBot(bot)
    const botAutomation = await runtime.createAutomation({
      ...BASE_INPUT,
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    expect(botAutomation.surface).toBeUndefined()
  })
})
