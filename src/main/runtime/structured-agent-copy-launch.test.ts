import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { StructuredSessionResumeCheck } from './session-tabs/chat/structured-session-resume-check'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import {
  createClaudeStructuredLaunchResolver,
  createCodexStructuredLaunchResolver,
  TEST_SPAWN_TOKEN
} from './agent-session/launch/structured-agent-launch-composition.test-support'
import { commitAgentSessionProviderSwitch } from './agent-session/records/agent-session-record-provider-switch'
import { applyAgentCopy, type AgentCopySettings } from '#shared/agent-launch/catalog/agent-copies'
import { structuredAgentLaunchEnv } from './agent-session/environment/structured-agent-launch-env'
import { partialRuntimeStore } from './construction/test-context/runtime-store-partial-fixture'
import { StructuredAgentAccountHomes } from './session-tabs/chat/structured-session-account-home'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import { resolveStructuredAgentCommand } from '../native-chat/agent-launch/structured-agent-command-resolution'
import {
  installedManagedAgentCommand,
  rememberManagedAgentRelease
} from '../managed-agent-cli/managed-agent-cli-registry'

const identity: AgentSessionJournalIdentity = {
  sessionId: 'chat',
  workspaceId: 'workspace-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  agent: 'claude',
  providerHandle: null
}

function launch(record = agentSessionRecordFixture({ sessionId: 'chat' })) {
  return createClaudeStructuredLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: vi.fn() },
    resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    resolveLaunchArgs: () => ['--from-settings'],
    hasTranscript: async () => false,
    resolveAgentCopyLaunch: (agent, copyId) =>
      agent === 'claude' && copyId === 'claude.code-mode'
        ? {
            launchEnv: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' },
            commandSettings: { agentCmdOverrides: { claude: '/opt/copy/claude' } },
            launchArgs: ['--model', 'haiku'],
            resolveCommand: () => ({ command: '/opt/copy/claude', prefixArgs: [] })
          }
        : null
  })({ identity, permissionMode: 'full-access' })
}

describe('a chat that runs as an agent copy', () => {
  const store = partialRuntimeStore({
    getSettings: (): AgentCopySettings => ({
      agentDefaultEnv: {
        claude: { CLAUDE_CONFIG_DIR: resolve('base-claude') },
        pi: { PI_CODING_AGENT_DIR: resolve('base-pi') },
        codex: { CODEX_HOME: resolve('base-codex') }
      },
      agentCopies: [
        {
          id: 'claude.code-mode',
          name: 'Code mode',
          agent: 'claude',
          env: { CLAUDE_CONFIG_DIR: resolve('copy-claude') }
        },
        {
          id: 'pi.work',
          name: 'Work',
          agent: 'pi',
          env: { PI_CODING_AGENT_DIR: resolve('copy-pi') }
        }
      ]
    })
  })
  const { resolveForSwitch } = new StructuredAgentAccountHomes({
    requireStore: () => store,
    launchEnv: (agent, settings) => structuredAgentLaunchEnv(agent, settings, {}),
    resolveWorktreePath: async () => process.cwd(),
    getAccounts: () => ({
      prepareHostAgentLaunch: async () => {},
      getClaudeConfigDirectory: () => null
    }),
    getCodexLaunchPreparer: () => null,
    getCodexLaunchHomeReader: () => null
  })

  it("starts with the copy's command, arguments and environment", async () => {
    const record = agentSessionRecordFixture({ sessionId: 'chat', agentCopy: 'claude.code-mode' })
    const copied = await launch(record)
    expect(copied.pathToClaudeCodeExecutable).toBe('/opt/copy/claude')
    expect(copied.options.extraArgs?.model).toBe('haiku')
    expect(copied.options.extraArgs).not.toHaveProperty('from-settings')
    expect(copied.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1')
  })

  it("keeps the agent's own setup for a chat without a copy", async () => {
    const plain = await launch()
    expect(plain.pathToClaudeCodeExecutable).toBe('/usr/local/bin/claude')
    expect(plain.options.extraArgs).toHaveProperty('from-settings')
  })

  it('refuses when the copy is gone instead of starting the agent', async () => {
    const record = agentSessionRecordFixture({ sessionId: 'chat', agentCopy: 'claude.gone' })
    await expect(launch(record)).rejects.toThrow('Unknown agent copy "claude.gone"')
  })

  it('starts plain Codex after a switch and runs the original copy on returning to Claude', async () => {
    const original = agentSessionRecordFixture({ sessionId: 'chat', agentCopy: 'claude.code-mode' })
    const switched = commitAgentSessionProviderSwitch(original, {
      provider: 'codex',
      accountHome: await resolveForSwitch('codex', original),
      now: 1
    })
    const codex = await createCodexStructuredLaunchResolver({
      store: { getRecord: () => switched, pinLaunchDirectory: vi.fn() },
      resolveCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
      resolveLaunchArgs: () => []
    })({ identity: { ...identity, agent: 'codex' }, spawnToken: TEST_SPAWN_TOKEN })
    expect(codex.command).toBe('/usr/local/bin/codex')
    expect(codex.codexHome).toBe(resolve('base-codex'))
    const returned = commitAgentSessionProviderSwitch(switched, {
      provider: 'claude',
      accountHome: await resolveForSwitch('claude', switched),
      now: 2
    })
    const claude = await launch(returned)
    expect(claude.pathToClaudeCodeExecutable).toBe('/opt/copy/claude')
    expect(claude.claudeConfigDir).toBe(resolve('copy-claude'))
  })

  it.each([
    { agentCopy: 'pi.work', home: 'copy-pi' },
    { agentCopy: undefined, home: 'base-pi' }
  ])('restores $home after switching to plain Claude and back', async ({ agentCopy, home }) => {
    const original = agentSessionRecordFixture({
      sessionId: 'chat',
      provider: 'pi',
      agentCopy,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: resolve(home) }
    })
    const switched = commitAgentSessionProviderSwitch(original, {
      provider: 'claude',
      accountHome: await resolveForSwitch('claude', original),
      now: 1
    })
    expect(switched.accountHome).toEqual({
      variable: 'CLAUDE_CONFIG_DIR',
      path: resolve('base-claude')
    })
    const returned = commitAgentSessionProviderSwitch(switched, {
      provider: 'pi',
      accountHome: await resolveForSwitch('pi', switched),
      now: 2
    })
    expect(returned.accountHome).toEqual({ variable: 'PI_CODING_AGENT_DIR', path: resolve(home) })
  })
})

describe.skipIf(process.platform === 'win32')(
  'a copy chat on a chat-only install, with no Claude CLI on this host',
  () => {
    afterEach(() => rememberManagedAgentRelease('claude', null))

    it("runs Orca's own Claude with the copy's arguments and environment", async () => {
      rememberManagedAgentRelease('claude', '/orca-data/agent-runtimes/claude/2.1.0')
      const copy = {
        id: 'claude.code-mode',
        name: 'Code mode',
        agent: 'claude' as const,
        args: '--model haiku',
        env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' }
      }
      const settings = {
        agentCmdOverrides: {},
        agentDefaultArgs: { claude: '--verbose' },
        agentDefaultEnv: {},
        agentCopies: [copy]
      }
      // The same pieces the runtime host builds for a copy, with nothing named claude on PATH.
      const copied = applyAgentCopy(settings, copy)
      const record = agentSessionRecordFixture({ sessionId: 'chat', agentCopy: copy.id })
      const launched = await createClaudeStructuredLaunchResolver({
        store: { getRecord: () => record, pinLaunchDirectory: vi.fn() },
        resolveCommand: () => {
          throw new Error('the base agent is never resolved for a copy chat')
        },
        resolveAuthPolicy: () => ({ account: 'system' }),
        resolveLaunchArgs: () => ['--from-settings'],
        hasTranscript: async () => false,
        resolveAgentCopyLaunch: (agent, copyId) =>
          agent === 'claude' && copyId === copy.id
            ? {
                launchEnv: structuredAgentLaunchEnv('claude', copied, {}),
                commandSettings: copied,
                launchArgs: structuredAgentConfiguredArgs('claude', copied),
                resolveCommand: (options) =>
                  resolveStructuredAgentCommand(
                    'claude',
                    copied,
                    { ...options, pathEnv: '' },
                    { resolve: (name) => name }
                  )
              }
            : null
      })({ identity, permissionMode: 'full-access' })
      expect(installedManagedAgentCommand('claude')).toBeTruthy()
      expect(launched.pathToClaudeCodeExecutable).toBe(installedManagedAgentCommand('claude'))
      expect(launched.options.extraArgs?.model).toBe('haiku')
      expect(launched.options.extraArgs).not.toHaveProperty('verbose')
      expect(launched.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1')
    })
  }
)

it('checks the saved Claude transcript in its own folder before closing a copy terminal', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'copy-resume-'))
  try {
    const home = resolve(root, 'copy')
    const id = 'b751e8b1-46ac-4027-a39b-281dacc9d1cc'
    const bucket = resolve(home, 'projects', 'workspace')
    mkdirSync(bucket, { recursive: true })
    const transcriptPath = resolve(bucket, `${id}.jsonl`)
    writeFileSync(transcriptPath, '{"uuid":"leaf"}\n')
    const agentCopy = 'claude.work'
    const store = partialRuntimeStore({
      getSettings: (): AgentCopySettings => ({
        agentCopies: [
          {
            id: agentCopy,
            agent: 'claude',
            name: 'Work',
            env: { CLAUDE_CONFIG_DIR: home }
          }
        ]
      })
    })
    const homes = new StructuredAgentAccountHomes({
      requireStore: () => store,
      launchEnv: (agent, settings) => structuredAgentLaunchEnv(agent, settings, {}),
      resolveWorktreePath: async () => root,
      getAccounts: () => ({
        prepareHostAgentLaunch: async () => {},
        getClaudeConfigDirectory: () => resolve(root, 'managed')
      }),
      getCodexLaunchPreparer: () => null,
      getCodexLaunchHomeReader: () => null
    })
    const check = new StructuredSessionResumeCheck({
      requireStore: () => store,
      prepareHostAgentLaunch: async () => {},
      resolveWorkspacePath: async () => root,
      getLaunchEnv: (agent, settings) => structuredAgentLaunchEnv(agent, settings, {}),
      resolveLocation: async () => agentSessionRecordFixture({ sessionId: 'chat' }).location,
      getAccountHomeResolver: (...args) => homes.resolverFor(...args),
      getAgentProviderSessionRows: () => [
        {
          state: 'done',
          prompt: '',
          agentType: 'claude',
          paneKey: 'tab:leaf',
          connectionId: null,
          stateStartedAt: 1,
          receivedAt: 2,
          providerSession: { key: 'session_id', id, transcriptPath }
        }
      ]
    })
    await expect(check.assertSavedConversationFound(root, 'claude', id)).rejects.toMatchObject({
      refusal: { details: { reason: 'transcriptUnreadable' } }
    })
    await expect(
      check.assertSavedConversationFound(root, 'claude', id, agentCopy)
    ).resolves.toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
