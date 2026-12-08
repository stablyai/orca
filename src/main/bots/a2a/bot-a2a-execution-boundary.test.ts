import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { botStructuredSessionWiring } from '../bot-structured-session-wiring'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { claudeBotSessionOptions } from '../../claude/structured/launch/claude-bot-session-options'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { assertLookAroundMayCall } from '../../runtime/rpc/look-around-rpc-guard'

it('keeps private startup inputs and every tool out of external sessions, including owner full-access settings', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-a2a-boundary-'))
  const db = new OrchestrationDb(':memory:')
  try {
    writeFileSync(join(directory, 'SOUL.md'), 'PRIVATE_OWNER_INSTRUCTIONS')
    writeFileSync(join(directory, 'MEMORY.md'), 'PRIVATE_OWNER_MEMORY')
    const sessionId = '11111111-1111-4111-8111-111111111111'
    db.recordBotConversationActsFor(sessionId, {
      actsFor: [{ kind: 'external', source: 'a2a', clientId: 'client-a' }]
    })
    const external = (id: string) =>
      db.getBotConversationActsFor(id)?.actsFor.some((asker) => asker.kind === 'external') === true
    const privateRead = () => {
      throw new Error('Private runtime data accessed')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the external branches execute; private sources deliberately throw.
    const deps = {
      a2a: {
        isSession: external,
        instructions: async () => 'Review code supplied by this client.'
      },
      store: () => ({
        getBots: () => [
          {
            id: 'bot-a',
            name: 'Reviewer',
            agent: 'claude',
            folderWorkspaceId: 'bot-home',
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
    const prompt = await wiring.resolveSessionInstructions(
      record,
      directory,
      'PRIVATE_LINKED_SKILLS',
      true
    )
    expect(prompt).toBe('Review code supplied by this client.')
    expect(
      await wiring.turnContext.plan(sessionId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'hello' }]
      })
    ).toBeNull()
    expect(await wiring.resolveSessionEnv(record)).toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false'
    })
    expect(await wiring.resolveSessionToolServers(record, directory, false)).toBe(
      SessionMcpTools.none
    )
    expect(await wiring.resolveSessionOwnSkills(record)).toEqual([])
    expect(wiring.readOnlySession(sessionId)).toBe('external-a2a')
    const options = await claudeBotSessionOptions(
      { instructions: async () => prompt, readOnly: wiring.readOnlySession(sessionId) },
      [],
      SessionMcpTools.none,
      { refused: { mcpConfig: false, envToDelete: [] }, mcpServersDelivery: 'argv' }
    )
    expect(options).toMatchObject({
      systemPrompt: 'Review code supplied by this client.',
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      settings: {
        disableAllHooks: true,
        autoMemoryEnabled: false,
        disableClaudeAiConnectors: true
      },
      persistSession: true
    })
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
        { getOrchestrationDb: () => db },
        {
          method: 'bots.items.list',
          orchestrationCompatibilityEvidence: { agentSessionId: sessionId }
        },
        undefined
      )
    ).toThrow('cannot call Orca tools')
    await expect(
      wiring.resolveSessionInstructions({ ...record, provider: 'codex' }, directory, null, true)
    ).rejects.toThrow('tool-free Claude')
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
