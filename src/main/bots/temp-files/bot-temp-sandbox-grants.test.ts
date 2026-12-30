import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { codexStructuredPermissionPolicy } from '#shared/agent-launch/permissions/codex-permission-policy'
import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import { claudeDiscoveryOptions } from '../../claude/structured/launch/claude-discovery-options'
import { claudeStructuredLaunchPart } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import { readCodexAutoSandbox } from '../../codex/structured/launch/codex-structured-auto-sandbox'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { prepareCodexThreadSkills } from '../../codex/structured/launch/codex-structured-skill-roots'
import {
  composeStructuredLaunch,
  type StructuredAgentLaunchSources
} from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { botTempFolderFor } from './bot-temp-folder'

function makeIdentity(record: AgentSessionRecord): AgentSessionJournalIdentity {
  return {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: record.provider,
    providerHandle: null
  }
}

function makeLaunchSources(
  record: AgentSessionRecord,
  cwd: string,
  env: Record<string, string>,
  overrides: Partial<StructuredAgentLaunchSources> = {}
): StructuredAgentLaunchSources {
  return {
    store: {
      pinLaunchDirectory: async () => record,
      selectWritableRecord: () => ({ kind: 'writable', record }),
      requireWritableRecord: () => record
    },
    resolveWorkspacePath: async () => cwd,
    resolveBaseEnvironment: async () => env,
    resolveAgentEnvironment: async () => env,
    ...overrides
  }
}

describe('ORCA_BOT_TEMP_DIR sandbox write grants for Codex auto and Claude acceptEdits', () => {
  let root: string
  let botTempDir: string
  let botHomeDir: string
  let visualsDir: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-temp-sandbox-'))
    botTempDir = botTempFolderFor('bot-sandbox', join(root, 'app-data', 'bot-temp'))
    botHomeDir = join(root, 'bots', 'sandbox-bot')
    visualsDir = join(root, 'chat-scratch', 'sess-1')
    await mkdir(botTempDir, { recursive: true })
    await mkdir(botHomeDir, { recursive: true })
    await mkdir(visualsDir, { recursive: true })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('includes botTempFolder in Codex auto sandbox writableRoots and omits it for non-bot chats', async () => {
    const connection = {
      request: vi.fn(async (method: string) => {
        if (method === 'config/read') {
          return {
            config: {
              sandbox_workspace_write: {
                writable_roots: ['/configured/root'],
                network_access: false,
                exclude_tmpdir_env_var: false,
                exclude_slash_tmp: false
              }
            }
          }
        }
        return { requirements: null }
      })
    }

    const botPolicy = await readCodexAutoSandbox(
      connection,
      { cwd: botHomeDir, visualsFolder: visualsDir, botTempFolder: botTempDir },
      'darwin'
    )
    expect(botPolicy?.type).toBe('workspaceWrite')
    if (botPolicy?.type === 'workspaceWrite') {
      expect(botPolicy.writableRoots).toEqual(['/configured/root', visualsDir, botTempDir])
    }

    const regularPolicy = await readCodexAutoSandbox(
      connection,
      { cwd: botHomeDir, visualsFolder: visualsDir },
      'darwin'
    )
    expect(regularPolicy?.type).toBe('workspaceWrite')
    if (regularPolicy?.type === 'workspaceWrite') {
      expect(regularPolicy.writableRoots).toEqual(['/configured/root', visualsDir])
      expect(regularPolicy.writableRoots).not.toContain(botTempDir)
    }
  })

  it('adds botTempFolder to Codex thread writable_roots even when visuals are disabled', async () => {
    const connection = {
      request: vi.fn(async (method: string) => {
        if (method === 'config/read') {
          return { config: { sandbox_workspace_write: { writable_roots: ['/configured/root'] } } }
        }
        return {}
      })
    }

    const prepared = await prepareCodexThreadSkills(connection, {
      cwd: botHomeDir,
      botTempFolder: botTempDir,
      permissionPolicy: codexStructuredPermissionPolicy('auto')
    })

    expect(prepared.threadConfig).toEqual({
      'sandbox_workspace_write.writable_roots': ['/configured/root', botTempDir]
    })

    const regular = await prepareCodexThreadSkills(connection, {
      cwd: botHomeDir,
      permissionPolicy: codexStructuredPermissionPolicy('auto')
    })
    expect(regular.threadConfig).toBeNull()
  })

  it('includes botTempDirectory in Claude additionalDirectories for bots and omits it for non-bot chats', () => {
    const botOptions = claudeDiscoveryOptions({
      configuredArgs: [],
      homePath: root,
      visuals: { pluginDir: null, scratchDirectory: visualsDir },
      botTempDirectory: botTempDir
    })
    expect(botOptions.additionalDirectories).toContain(visualsDir)
    expect(botOptions.additionalDirectories).toContain(botTempDir)

    const regularOptions = claudeDiscoveryOptions({
      configuredArgs: [],
      homePath: root,
      visuals: { pluginDir: null, scratchDirectory: visualsDir }
    })
    expect(regularOptions.additionalDirectories).toContain(visualsDir)
    expect(regularOptions.additionalDirectories).not.toContain(botTempDir)
  })

  it('threads resolveBotTempFolder through launch composition for Codex and Claude while blocking read-only sessions', async () => {
    const codexHome = join(root, 'codex-home')
    await mkdir(codexHome, { recursive: true })
    const codexRecord: AgentSessionRecord = {
      ...agentSessionRecordFixture(),
      sessionId: 'sess-codex-bot',
      provider: 'codex',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, codexHome)
    }
    const codexPart = codexStructuredLaunchPart({
      savedSession: { hasProviderTurn: async () => false },
      resolveLaunchArgs: () => [],
      resolveCommand: () => ({ command: '/usr/bin/codex', prefixArgs: [] })
    })

    const codexBotResolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      makeLaunchSources(
        codexRecord,
        botHomeDir,
        { ORCA_CODEX_HOME: codexHome },
        { resolveBotTempFolder: async () => botTempDir }
      ),
      codexPart
    )
    const codexBotLaunch = await codexBotResolve({
      identity: makeIdentity(codexRecord),
      spawnToken: 'tok-codex-bot',
      permissionMode: 'auto'
    })
    expect(codexBotLaunch.botTempFolder).toBe(botTempDir)

    const codexReadOnlyResolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      makeLaunchSources(
        codexRecord,
        botHomeDir,
        { ORCA_CODEX_HOME: codexHome },
        { resolveBotTempFolder: async () => botTempDir, readOnlySession: () => 'look-around' }
      ),
      codexPart
    )
    const codexReadOnlyLaunch = await codexReadOnlyResolve({
      identity: makeIdentity(codexRecord),
      spawnToken: 'tok-codex-ro',
      permissionMode: 'auto'
    })
    expect(codexReadOnlyLaunch.botTempFolder).toBeUndefined()

    const claudeHome = join(root, 'claude-home')
    await mkdir(claudeHome, { recursive: true })
    const claudeRecord: AgentSessionRecord = {
      ...agentSessionRecordFixture(),
      sessionId: 'sess-claude-bot',
      provider: 'claude',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, claudeHome)
    }
    const claudePart = claudeStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system', env: {} }),
      hasTranscript: async () => false
    })

    const claudeBotResolve = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      makeLaunchSources(
        claudeRecord,
        botHomeDir,
        { HOME: root },
        { resolveBotTempFolder: async () => botTempDir }
      ),
      claudePart
    )
    const claudeBotLaunch = await claudeBotResolve({
      identity: makeIdentity(claudeRecord),
      spawnToken: 'tok-claude-bot',
      permissionMode: 'auto'
    })
    expect(claudeBotLaunch.options.additionalDirectories).toContain(botTempDir)

    const claudeNonBotResolve = composeStructuredLaunch(
      CLAUDE_STRUCTURED_AGENT,
      makeLaunchSources(claudeRecord, botHomeDir, { HOME: root }),
      claudePart
    )
    const claudeNonBotLaunch = await claudeNonBotResolve({
      identity: makeIdentity(claudeRecord),
      spawnToken: 'tok-claude-nonbot',
      permissionMode: 'auto'
    })
    expect(claudeNonBotLaunch.options.additionalDirectories).not.toContain(botTempDir)
  })
})
