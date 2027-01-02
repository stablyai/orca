import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { externalClaudeEnvironment } from '../../claude/structured/launch/claude-external-launch-policy'
import { requireExternalClaudePolicy } from '../../claude/structured/launch/claude-external-managed-policy'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { botStructuredSessionWiring } from '../chats/bot-structured-session-wiring'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { claudeBotSessionOptions } from '../../claude/structured/launch/claude-bot-session-options'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { claudeStructuredLaunchPart } from '../../claude/structured/launch/claude-structured-launch-resolution'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import { assertLookAroundMayCall } from '../../runtime/rpc/look-around-rpc-guard'

it('keeps private startup inputs and every tool out of external sessions, including owner full-access settings', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-a2a-boundary-'))
  const db = new OrchestrationDb(':memory:')
  try {
    writeFileSync(join(directory, 'SOUL.md'), 'PRIVATE_OWNER_INSTRUCTIONS')
    writeFileSync(join(directory, 'MEMORY.md'), 'PRIVATE_OWNER_MEMORY')
    const sessionId = '11111111-1111-4111-8111-111111111111'
    db.botConversationActsFor.recordBotConversationActsFor(sessionId, {
      actsFor: [{ kind: 'external', source: 'a2a', clientId: 'client-a' }]
    })
    const ownerHome = '22222222-2222-4222-8222-222222222222'
    const external = (id: string) =>
      db.botConversationActsFor
        .getBotConversationActsFor(id)
        ?.actsFor.some((asker) => asker.kind === 'external') === true
    let configuredAgent = 'claude'
    const privateRead = () => {
      throw new Error('Private runtime data accessed')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the external branches execute; private sources deliberately throw.
    const deps = {
      a2a: {
        isSession: external,
        instructions: async () => 'Review code supplied by this client.'
      },
      rootOfSession: () => ownerHome,
      writerLines: {
        line: async () => ({ text: 'Private writer identity', given: () => {} }),
        forget: () => {}
      },
      store: () => ({
        getBots: () => [
          {
            id: 'bot-a',
            name: 'Reviewer',
            agent: configuredAgent,
            folderWorkspaceId: 'bot-home',
            chatSessionId: ownerHome,
            permissionMode: 'full-access',
            hostMcpServers: true
          }
        ],
        getRepos: privateRead
      }),
      bots: { endFirstRun: privateRead, memory: undefined },
      chats: undefined,
      work: { turnNote: privateRead, handedOver: privateRead, turnEnded: privateRead },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
      turnReplied: privateRead
    } as unknown as Parameters<typeof botStructuredSessionWiring>[0]
    const wiring = botStructuredSessionWiring(deps)
    const record = agentSessionRecordFixture({
      sessionId,
      provider: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'folder:bot-home',
        workspaceKind: 'folder'
      }
    })
    const ownerRecord = { ...record, sessionId: ownerHome }
    expect(wiring.onProviderSwitched.ownerHomeSwitchKey?.(ownerRecord, 'pi')).toBe(
      'pi/0/["claude",null,[]]'
    )
    expect(wiring.onProviderSwitched.isOwnerHomeSwitch?.(ownerRecord, 'pi')).toBe(true)
    expect(wiring.onProviderSwitched.ownerHomeSwitchKey?.(record, 'pi')).toBeUndefined()
    expect(wiring.onProviderSwitched.isOwnerHomeSwitch?.(record, 'pi')).toBe(false)
    const prompt = await wiring.resolveSessionInstructions(
      record,
      directory,
      'PRIVATE_LINKED_SKILLS',
      true
    )
    expect(prompt).toBe('Review code supplied by this client.')
    const message: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'hello' }]
    }
    expect(await wiring.turnContext.plan(sessionId, message)).toBeNull()
    expect(await wiring.turnContext.writerLine?.(sessionId, message, false)).toBeNull()
    expect(await wiring.turnContext.writerLine?.(ownerHome, message, false)).toMatchObject({
      text: 'Private writer identity'
    })
    expect(await wiring.resolveSessionEnv(record)).toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_ENABLE_CFC: '0',
      CLAUDE_CODE_PLUGIN_DIRS: '',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false'
    })
    expect(await wiring.resolveSessionToolServers(record, directory, false)).toBe(
      SessionMcpTools.none
    )
    expect(await wiring.resolveSessionOwnSkills(record)).toEqual([])
    expect(wiring.readOnlySession(sessionId)).toBe('external-a2a')
    wiring.turnContext.compacted?.(ownerHome)
    wiring.turnContext.compacted?.(sessionId)
    expect(wiring.turnContext.compactionGeneration?.(ownerHome)).toBe(1)
    expect(wiring.turnContext.compactionGeneration?.(sessionId)).toBe(0)
    const options = await claudeBotSessionOptions(
      { instructions: async () => prompt, readOnly: wiring.readOnlySession(sessionId) },
      NO_LINKED_SKILLS,
      SessionMcpTools.none,
      { refused: { mcpConfig: false, envToDelete: [] }, mcpServersDelivery: 'argv' }
    )
    expect(options).toMatchObject({
      systemPrompt: 'Review code supplied by this client.',
      tools: [],
      verbatimPrompts: true,
      skills: [],
      plugins: [],
      additionalDirectories: [],
      settingSources: [],
      strictMcpConfig: true,
      settings: {
        disableAllHooks: true,
        autoMemoryEnabled: false,
        disableClaudeAiConnectors: true
      },
      persistSession: true
    })
    await expect(
      claudeBotSessionOptions(
        { instructions: async () => prompt, readOnly: 'external-a2a' },
        NO_LINKED_SKILLS,
        SessionMcpTools.none,
        { refused: { mcpConfig: true, envToDelete: [] }, mcpServersDelivery: 'argv' }
      )
    ).rejects.toThrow('managed policy refuses isolated MCP')
    const hook = options.hooks!.PreToolUse![0]!.hooks[0]!
    for (const tool of ['Read', 'Bash', 'Write', 'mcp__owner__secrets', 'Agent']) {
      const result = await hook(
        {
          hook_event_name: 'PreToolUse',
          session_id: sessionId,
          transcript_path: '',
          cwd: directory,
          tool_name: tool,
          tool_input: { file_path: join(directory, 'MEMORY.md') },
          tool_use_id: 'fixture'
        },
        'fixture',
        { signal: new AbortController().signal }
      )
      expect(result).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })
    }
    expect(() =>
      assertLookAroundMayCall(
        { parts: { orchestration: { getExistingOrchestrationDbForReceipts: () => db } } },
        {
          method: 'bots.items.list',
          orchestrationCompatibilityEvidence: { agentSessionId: sessionId }
        },
        undefined
      )
    ).toThrow('cannot call Orca tools')
    configuredAgent = 'pi'
    expect(
      await wiring.resolveSessionInstructions({ ...record, provider: 'pi' }, directory, null, true)
    ).toBe('Review code supplied by this client.')
    await expect(
      wiring.resolveSessionInstructions({ ...record, provider: 'codex' }, directory, null, true)
    ).rejects.toThrow('published reply-only boundary')
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('enforces the external boundary in final launch resolution without stripping local settings', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-a2a-launch-'))
  try {
    writeFileSync(
      join(directory, '.claude.json'),
      JSON.stringify({ claudeInChromeDefaultEnabled: true })
    )
    const record = agentSessionRecordFixture({
      sessionId: '22222222-2222-4222-8222-222222222222',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: directory }
    })
    const basis: StructuredAgentLaunchBasis = {
      record,
      launchDirectory: async () => directory,
      baseEnvironment: async () => ({
        HOME: directory,
        CLAUDE_CONFIG_DIR: directory,
        CLAUDE_CODE_PLUGIN_DIRS: '/private/plugins',
        CLAUDE_CODE_ENABLE_CFC: '1'
      }),
      launchEnv: () => ({}),
      environment: async () => ({}),
      visuals: async () => null,
      instructions: async () => 'Review client supplied code.',
      toolServers: async () => SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      permissionMode: 'full-access',
      readOnly: 'external-a2a',
      toolFree: true
    }
    const deps = {
      resolveLaunchArgs: () => [
        '--mcp-config',
        '/private/mcp.json',
        '--plugin-dir',
        '/private/plugin',
        '--settings',
        '/private/settings.json',
        '--tools',
        'Read,Bash',
        '--add-dir',
        '/private/files',
        '--chrome'
      ],
      resolveCommand: () => ({ command: '/synthetic/claude', prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system' as const }),
      promptSuggestions: () => true,
      artifactTool: () => true,
      backgroundCompaction: () => true,
      cliFlags: { check: async () => 'supported' as const },
      hasTranscript: async () => true
    }
    const identity = {
      sessionId: record.sessionId,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude' as const,
      providerHandle: null
    }
    vi.mocked(requireExternalClaudePolicy).mockRejectedValueOnce(
      new Error('Managed policy refused')
    )
    await expect(claudeStructuredLaunchPart(deps)(basis, identity)).rejects.toThrow(
      'Managed policy refused'
    )
    const external = await claudeStructuredLaunchPart(deps)(basis, identity)
    expect(external.launch.resumesTranscript).toBe(false)
    expect(external.launch.options).toMatchObject({
      additionalDirectories: [],
      plugins: [],
      skills: [],
      tools: [],
      settingSources: [],
      verbatimPrompts: true,
      strictMcpConfig: true
    })
    expect(external.launch.options.promptSuggestions).toBeUndefined()
    expect(external.launch.backgroundCompaction).toBeUndefined()
    expect(external.launch.options.extraArgs).toEqual({
      'replay-user-messages': null,
      'thinking-display': 'summarized'
    })
    expect(external.env).toMatchObject({
      CLAUDE_CODE_ARTIFACT: '0',
      CLAUDE_CODE_ENABLE_CFC: '0',
      CLAUDE_CODE_PLUGIN_DIRS: '',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false'
    })
    const local = await claudeStructuredLaunchPart(deps)(
      { ...basis, readOnly: null, toolFree: false },
      identity
    )
    expect(local.launch.backgroundCompaction).toBe(true)
    expect(local.launch.resumesTranscript).toBe(true)
    expect(local.launch.options.additionalDirectories).toEqual(['/private/files'])
    expect(local.launch.options.extraArgs).toMatchObject({
      'mcp-config': '/private/mcp.json',
      'plugin-dir': '/private/plugin',
      settings: '/private/settings.json',
      tools: 'Read,Bash',
      chrome: null
    })
    expect(local.launch.options.promptSuggestions).toBe(true)
    expect(local.env.CLAUDE_CODE_ARTIFACT).toBe('1')
    expect(local.launch.options.verbatimPrompts).toBeUndefined()
    for (const support of ['unknown', 'unsupported'] as const) {
      await expect(
        claudeStructuredLaunchPart({ ...deps, cliFlags: { check: async () => support } })(
          basis,
          identity
        )
      ).rejects.toThrow('2.1.248')
    }
    await expect(
      claudeStructuredLaunchPart({
        ...deps,
        resolveCommand: () => ({
          command: '/synthetic/wrapper',
          prefixArgs: ['--settings', '/private/settings.json']
        })
      })(basis, identity)
    ).rejects.toThrow('prefix arguments')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

vi.mock('../../claude/structured/launch/claude-external-managed-policy', () => ({
  requireExternalClaudePolicy: vi.fn(async () => {})
}))

it('removes Windows case aliases before enforcing external launch restrictions', () => {
  expect(
    externalClaudeEnvironment(
      {
        claude_code_artifact: '1',
        Claude_Code_Enable_Cfc: '1',
        claude_code_plugin_dirs: '/private/plugins',
        claude_code_disable_auto_memory: '0',
        enable_claudeai_mcp_servers: 'true',
        PATH: '/runtime'
      },
      'win32'
    )
  ).toEqual({
    CLAUDE_CODE_ARTIFACT: '0',
    CLAUDE_CODE_ENABLE_CFC: '0',
    CLAUDE_CODE_PLUGIN_DIRS: '',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    PATH: '/runtime'
  })
})
