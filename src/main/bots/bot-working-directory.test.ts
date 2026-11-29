// @orca-isolated-worker -- Uses temporary SQLite journal worker bundle via openTestAgentSessionRecordStore.
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_PATH_LENGTH } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botOfSessionRecord } from '../../shared/bots/bot-homes'
import { botMemorySourcesOf } from '../../shared/bots/bot-memory-source'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import { composeWorktreeId } from '../../shared/worktree/id'
import { callMcpConnectWithCallerPidCompat } from '../../cli/mcp/mcp-caller-pid-compat'
import { RuntimeRpcFailureError } from '../../cli/runtime/connection/types'
import { mcpServerConnection } from '../mcp-servers/mcp-server-connection'
import { scrubBotToolSecrets } from '../runtime/rpc/methods/bots-tools'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  agentSessionLaunchFolderMissing,
  resolveAgentSessionLaunchDirectory
} from '../runtime/agent-session/launch/agent-session-launch-directory'
import { createCodexStructuredLaunchResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  createMcpCallerTestHarness,
  createQueueIsolationHarness,
  makeMemoryEditTurnItems,
  makeSessionRecord,
  reservePersistedBotSession,
  runHungRetirementTimeoutProbe
} from './bot-working-directory.test-fixture'
import { applyBotPackage } from './bot-package-apply'
import {
  botChatSessions,
  normalizeBotWorkingDirectory,
  preflightBotSessionTarget,
  validateBotSessionTarget
} from './bot-chat-session'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import {
  botHomeFolder,
  containedBotHomeFilesystem,
  localBotHomeFilesystem,
  sameBotHostPath,
  writeBotHome
} from './bot-home'
import { appendJournalLines } from './bot-memory-journal'
import { createBotMemoryRecord } from './bot-memory-record'
import { linkBotOwnSkills } from './bot-own-skills'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { useBotToolCredentialsRoot } from './bot-tool-credentials'
import { writeBotToolServers } from './bot-tools-file'
import { MCP_HOST_LIST_RELAY_OWNER } from './tool-relay/bot-tool-relay'
import { TAKEN } from './bot-turn-rules.test-fixture'
import { writesHomeFile } from './bot-turn-source'
import { makeTestBot } from './bot.test-fixture'

const testPaths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => testPaths.userData
}))

describe('decoupled bot home identity and session workingDirectory', () => {
  let root: string
  const databases: OrchestrationDb[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-workdir-'))
    testPaths.userData = join(root, 'user-data')
    useBotToolCredentialsRoot(join(root, 'credentials'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/, '$1'),
      describeProtectionGap: () => null
    })
  })

  afterEach(async () => {
    useBotToolCredentialsRoot(null)
    _resetSecretStoreForTests()
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    for (const db of databases.splice(0)) {
      db.close()
    }
    await rm(root, { recursive: true, force: true })
  })

  it('isolates Bot Home identity, own skills, tools, and memory provenance from an external project directory', async () => {
    const botsRoot = join(root, 'bots')
    const bot = makeTestBot({
      id: 'bot-arch',
      name: 'Architect',
      folder: 'architect',
      folderWorkspaceId: 'fw-arch',
      agent: 'codex'
    })
    const botHome = botHomeFolder(bot, botsRoot)
    await writeBotHome(localBotHomeFilesystem, botHome, bot, undefined, botsRoot)
    await writeFile(join(botHome, 'SOUL.md'), 'Prefer pure state transitions.\n')
    await writeFile(join(botHome, 'MEMORY.md'), '- 2026-11-01 check invariants\n')
    await mkdir(join(botHome, 'skills', 'release-check'), { recursive: true })
    await writeFile(
      join(botHome, 'skills', 'release-check', 'SKILL.md'),
      '---\nname: release-check\ndescription: Verify release invariants\n---\n'
    )
    await mkdir(join(botHome, '.claude', 'skills', 'claude-only'), { recursive: true })
    await writeFile(
      join(botHome, '.claude', 'skills', 'claude-only', 'SKILL.md'),
      '---\nname: claude-only\ndescription: Claude legacy skill\n---\n'
    )
    await mkdir(join(botHome, '.agents', 'skills', 'codex-only'), { recursive: true })
    await writeFile(
      join(botHome, '.agents', 'skills', 'codex-only', 'SKILL.md'),
      '---\nname: codex-only\ndescription: Agents legacy skill\n---\n'
    )
    await writeBotToolServers(botHome, [
      { name: 'sentry', command: 'npx', args: ['-y', '@sentry/mcp-server'] }
    ])

    const projectDir = join(root, '项目 Workspace', 'orca-target-app')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'CLAUDE.md'), '# Project Claude Rules\n')
    await writeFile(join(projectDir, 'AGENTS.md'), '# Project Agent Rules\n')
    await writeFile(join(projectDir, 'SOUL.md'), '# Unrelated Project Soul Doc\n')

    const worktreeKey = worktreeWorkspaceKey(composeWorktreeId('repo-app', projectDir))
    const journals = new Map<string, AgentJournalRenderItem[]>()
    const record = makeSessionRecord({
      sessionId: 'sess-worktree-bot',
      workspaceId: worktreeKey,
      workspaceKind: 'git-worktree',
      botId: bot.id,
      launchDirectory: projectDir
    })
    const memory = createBotMemoryRecord(localBotHomeFilesystem)
    const wiring = botStructuredSessionWiring({
      store: () => ({ getBots: () => [bot], getRepos: () => [] }),
      bots: { endFirstRun: async () => {}, memory },
      chats: {
        sourcesAfter: async (sessionId, after) =>
          botMemorySourcesOf(
            (journals.get(sessionId) ?? [])
              .filter((item) => after === null || item.sequence > after)
              .map(({ body }) => body)
          ),
        turnRanSince: async () => false
      },
      work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
      turnReplied: () => {},
      botsRoot: () => botsRoot
    })
    const resolveLaunch = createCodexStructuredLaunchResolver({
      resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
      resolveLaunchArgs: async () => [],
      store: {
        getRecord: (id) => (id === record.sessionId ? record : null),
        pinLaunchDirectory: async (_id, launchDirectory) => ({ ...record, launchDirectory })
      },
      resolveWorkspacePath: async () => projectDir,
      resolveInstructions: wiring.resolveSessionInstructions,
      resolveToolServers: wiring.resolveSessionToolServers,
      prepareLaunch: wiring.prepareSessionLaunch,
      resolveLinkedSkills: wiring.resolveSessionLinkedSkills,
      reportLinkedSkills: wiring.reportSessionLinkedSkills,
      readOnlySession: wiring.readOnlySession
    })

    const launch = await resolveLaunch({
      identity: {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'codex',
        providerHandle: null
      }
    })
    expect(launch.cwd).toBe(projectDir)
    expect(launch.developerInstructions).toContain('Prefer pure state transitions.')
    expect(launch.developerInstructions).toContain('2026-11-01 check invariants')
    expect(launch.developerInstructions).not.toContain('Unrelated Project Soul Doc')

    const linkedSkills = await wiring.resolveSessionLinkedSkills(record)
    expect(linkedSkills.projects.flatMap((p) => p.skills.map((s) => s.name))).toEqual([
      'codex-only',
      'release-check'
    ])
    expect((await readdir(join(linkedSkills.root!.pluginDir, 'skills'))).sort()).toEqual([
      'codex-only',
      'release-check'
    ])
    expect((await readdir(join(linkedSkills.root!.pluginDir, '.claude', 'skills'))).sort()).toEqual(
      ['claude-only', 'release-check']
    )
    expect(launch.linkedSkillsRoot).toBe(linkedSkills.root?.skillsRoot)

    const tools = await wiring.resolveSessionToolServers(record, projectDir, false)
    expect(tools.servers).toEqual([
      { name: 'sentry', command: 'npx', args: ['-y', '@sentry/mcp-server'] }
    ])

    expect(
      writesHomeFile(
        {
          kind: 'tool-call',
          name: 'Edit',
          input: { file_path: 'SOUL.md', new_string: 'x' },
          state: 'completed'
        },
        'SOUL.md',
        botHome,
        projectDir
      )
    ).toBe(false)
    expect(
      writesHomeFile(
        {
          kind: 'tool-call',
          name: 'Edit',
          input: { file_path: join(botHome, 'SOUL.md'), new_string: 'x' },
          state: 'completed'
        },
        'SOUL.md',
        botHome,
        projectDir
      )
    ).toBe(true)

    wiring.turnContext.handedOver?.(record.sessionId, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'remember small diffs' }]
    })
    ;(
      await wiring.turnContext.plan(record.sessionId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'remember small diffs' }]
      })
    )?.given(TAKEN)
    await writeFile(
      join(botHome, 'MEMORY.md'),
      '- 2026-11-02 ship small diffs\n- 2026-11-01 check invariants\n'
    )
    const turnItems = makeMemoryEditTurnItems(botHome)
    journals.set(record.sessionId, turnItems)
    wiring.turnContext.turnEnded?.(
      record.sessionId,
      'turn-1',
      async () => ({ items: turnItems, openerIds: new Map() }),
      async () => {}
    )
    await memory.after(bot.id, async () => undefined)

    expect(await readFile(join(botHome, 'MEMORY.md'), 'utf8')).toBe(
      '- 2026-11-02 ship small diffs · from: Group Architecture\n- 2026-11-01 check invariants\n'
    )
    expect((await readdir(projectDir)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'SOUL.md'])
  })

  it('refuses symlinked Bot Home directories and symlinked generated files without touching external files', async () => {
    const botsRoot = join(root, 'bots')
    await mkdir(botsRoot, { recursive: true })
    const externalRepo = join(root, 'external-repo')
    await mkdir(externalRepo, { recursive: true })
    await writeFile(join(externalRepo, 'AGENTS.md'), '# Repo Agents\n')
    await writeFile(join(externalRepo, 'CLAUDE.md'), '# Repo Claude\n')

    const redirectedBot = makeTestBot({ id: 'bot-link', folder: 'linked-home' })
    const redirectedHome = botHomeFolder(redirectedBot, botsRoot)
    await symlink(externalRepo, redirectedHome, process.platform === 'win32' ? 'junction' : 'dir')

    await expect(
      writeBotHome(localBotHomeFilesystem, redirectedHome, redirectedBot, undefined, botsRoot)
    ).rejects.toThrow('bot_home_symlink_escape')
    await expect(
      applyBotPackage(
        {
          bots: { delete: async () => ({ deleted: true }) },
          filesystem: localBotHomeFilesystem,
          botsRoot: () => botsRoot,
          createPausedSchedule: async () => {}
        },
        redirectedBot,
        {
          files: [{ to: 'SOUL.md', text: 'hijack' }],
          tools: [],
          schedules: [],
          setup: { connectors: [], toolsToSignIn: [], schedulesOff: [], eventsSuggested: [] }
        }
      )
    ).rejects.toThrow('bot_home_symlink_escape')

    const realBot = makeTestBot({ id: 'bot-real', folder: 'real-home' })
    const realHome = botHomeFolder(realBot, botsRoot)
    await writeBotHome(localBotHomeFilesystem, realHome, realBot, undefined, botsRoot)
    await rm(join(realHome, 'AGENTS.md'))
    await symlink(join(externalRepo, 'AGENTS.md'), join(realHome, 'AGENTS.md'))

    await expect(
      writeBotHome(
        localBotHomeFilesystem,
        realHome,
        { ...realBot, name: 'Renamed Bot' },
        undefined,
        botsRoot
      )
    ).rejects.toThrow('bot_home_symlink_escape')
    await expect(linkBotOwnSkills(redirectedHome, botsRoot)).rejects.toThrow(
      'bot_home_symlink_escape'
    )

    // Monthly journal write must also refuse when `<home>/memory` redirects to an external directory with an existing `journal/` subfolder.
    await mkdir(join(externalRepo, 'journal'), { recursive: true })
    await rm(join(realHome, 'memory'), { recursive: true, force: true })
    await symlink(
      externalRepo,
      join(realHome, 'memory'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(
      appendJournalLines(containedBotHomeFilesystem(localBotHomeFilesystem, botsRoot), realHome, [
        '- 2026-12-01 | item #1 | done | Ship containment'
      ])
    ).rejects.toThrow('bot_home_symlink_escape')
    expect(await readdir(join(externalRepo, 'journal'))).toEqual([])

    // `scrubBotToolSecrets` / tool migration must refuse when `<home>/.orca` redirects to an external directory with legacy inline headers.
    const externalOrca = join(root, 'external-orca-tools')
    await mkdir(externalOrca, { recursive: true })
    const externalToolsJson =
      '{"servers":[{"name":"ext-srv","url":"https://example.com/mcp","headers":{"authorization":"Bearer ext-secret"}}]}\n'
    await writeFile(join(externalOrca, 'bot-tools.json'), externalToolsJson, 'utf8')
    await rm(join(realHome, '.orca'), { recursive: true, force: true })
    await symlink(
      externalOrca,
      join(realHome, '.orca'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scrubBotToolSecrets throws on contained readBotToolServers before reading runtime.
      scrubBotToolSecrets({} as never, realBot, botsRoot)
    ).rejects.toThrow('bot_home_symlink_escape')
    expect(await readFile(join(externalOrca, 'bot-tools.json'), 'utf8')).toBe(externalToolsJson)

    // Symlinked parent alias above `botsRoot` (like macOS `/var` -> `/private/var`) must not fail double-containment.
    const aliasParent = join(root, 'alias-parent')
    const realParent = join(root, 'real-parent')
    await mkdir(join(realParent, 'bots'), { recursive: true })
    await symlink(realParent, aliasParent, process.platform === 'win32' ? 'junction' : 'dir')
    const aliasedBotsRoot = join(aliasParent, 'bots')
    const canonicalBotsRoot = join(realParent, 'bots')
    const aliasBot = makeTestBot({ id: 'bot-alias', folder: 'alias-home' })
    const aliasHome = botHomeFolder(aliasBot, aliasedBotsRoot)
    await writeBotHome(
      containedBotHomeFilesystem(localBotHomeFilesystem, aliasedBotsRoot),
      aliasHome,
      aliasBot,
      undefined,
      aliasedBotsRoot
    )
    await writeBotToolServers(aliasHome, [{ name: 'alias-mcp', command: 'echo', args: ['ok'] }])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests tool snapshot/scrub containment under canonical vs aliased root before reading runtime.
    const emptyRuntime = {} as never
    await expect(
      scrubBotToolSecrets(emptyRuntime, aliasBot, canonicalBotsRoot)
    ).resolves.toBeUndefined()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests preflight end-to-end with canonical botsRoot + aliased Home workingDirectory.
    const aliasPreflightRuntime = {
      bots: { list: () => [aliasBot] },
      resolveRuntimeFileTarget: async () => ({
        worktree: { id: folderWorkspaceKey(aliasBot.folderWorkspaceId), path: aliasHome }
      }),
      getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
    } as never
    await expect(
      preflightBotSessionTarget(
        aliasPreflightRuntime,
        aliasBot,
        { workingDirectory: join(aliasHome, 'memory') },
        canonicalBotsRoot
      )
    ).resolves.toMatchObject({ workingDirectory: join(aliasHome, 'memory') })

    expect(await readFile(join(externalRepo, 'AGENTS.md'), 'utf8')).toBe('# Repo Agents\n')
    expect(await readFile(join(externalRepo, 'CLAUDE.md'), 'utf8')).toBe('# Repo Claude\n')
  })

  it('enforces bot opt-in, owner revocation, and deleted-bot refusal across bare-env MCP bridges and external sessions', async () => {
    const botsRoot = join(root, 'bots')
    const hostMcpFolder = join(root, 'host-mcp')
    const projectDir = join(root, 'project')
    await mkdir(projectDir, { recursive: true })
    const worktreeKey = worktreeWorkspaceKey(composeWorktreeId('repo-1', projectDir))

    const { added, addedCmd, state, runtime, deps } = await createMcpCallerTestHarness({
      hostMcpFolder,
      projectDir,
      worktreeKey
    })

    // Bare-env bridge spawned under the external-cwd bot (5020 -> 5010 -> 5000) is refused while hostMcpServers is off.
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerPid: 5020
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    // Unverified/reparented bare-env caller (7777 -> 1) fails closed instead of falling back to normal project rules.
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerPid: 7777
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    // Verified normal local PTY terminal root (8010 -> 8000, with no structured session record) preserves host MCP access.
    state.lookupCalls = 0
    const ptyConn = await mcpServerConnection(
      runtime,
      { id: added.id, agent: 'cursor', workspaceId: worktreeKey, cwd: projectDir, callerPid: 8010 },
      deps
    )
    expect(ptyConn.on).toBe(true)
    expect(state.grantedOwners).toEqual([MCP_HOST_LIST_RELAY_OWNER])

    // Known bot PID (5000) with missing creationTimeMs must fail closed immediately even if its parent is normal PTY root 8000.
    const savedRows = state.processRows
    state.processRows = [
      { pid: 8000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 5000, ppid: 8000 },
      { pid: 5020, ppid: 5000, creationTimeMs: 1_010 }
    ]
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerPid: 5020
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })
    state.processRows = savedRows

    // Unknown `callerSessionId` when bots exist fails closed rather than falling back to normal host-list rules.
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerSessionId: 'sess-unverified-missing'
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    // Verified normal structured session in the same project (6010 -> 6000) preserves host MCP access.
    state.lookupCalls = 0
    const normalConn = await mcpServerConnection(
      runtime,
      { id: added.id, agent: 'cursor', workspaceId: worktreeKey, cwd: projectDir, callerPid: 6010 },
      deps
    )
    expect(normalConn.on).toBe(true)
    expect(state.grantedOwners).toEqual([MCP_HOST_LIST_RELAY_OWNER, MCP_HOST_LIST_RELAY_OWNER])

    // Once the bot opts in, bare-env bridge binds to bot.id.
    state.botEnabled = true
    state.lookupCalls = 0
    const botConn = await mcpServerConnection(
      runtime,
      { id: added.id, agent: 'cursor', workspaceId: worktreeKey, cwd: projectDir, callerPid: 5020 },
      deps
    )
    expect(botConn.on).toBe(true)
    expect(state.grantedOwners).toEqual([
      MCP_HOST_LIST_RELAY_OWNER,
      MCP_HOST_LIST_RELAY_OWNER,
      'bot-cursor'
    ])

    // True in-flight revocation across BOTH relay and non-relay (`stdio` command) exits.
    for (const serverId of [added.id, addedCmd.id]) {
      state.lookupCalls = 0
      let enteredSecondCheck!: () => void
      const reachedSecondCheck = new Promise<void>((resolve) => {
        enteredSecondCheck = resolve
      })
      let releaseSecondCheck!: () => void
      state.pauseSecondLookup = () => {
        enteredSecondCheck()
        return new Promise<void>((resolve) => {
          releaseSecondCheck = resolve
        })
      }
      const inFlightGrant = mcpServerConnection(
        runtime,
        {
          id: serverId,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerPid: 5020
        },
        deps
      )
      await reachedSecondCheck
      state.generations.set('bot-cursor', (state.generations.get('bot-cursor') ?? 1) + 1)
      releaseSecondCheck()
      state.pauseSecondLookup = null
      await expect(inFlightGrant).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })
    }
    expect(state.grantedOwners).toEqual([
      MCP_HOST_LIST_RELAY_OWNER,
      MCP_HOST_LIST_RELAY_OWNER,
      'bot-cursor'
    ])

    // Older hosts rejecting unrecognized `callerPid` with `invalid_argument` are retried without `callerPid`.
    const sentPayloads: Record<string, unknown>[] = []
    const compatReply = await callMcpConnectWithCallerPidCompat(
      {
        call: async (_method, payload) => {
          sentPayloads.push(payload)
          if ('callerPid' in payload) {
            throw new RuntimeRpcFailureError({
              id: 'req-1',
              ok: false,
              error: {
                code: 'invalid_argument',
                message: 'Invalid params for mcpServers.connect: Unrecognized key: "callerPid"'
              }
            })
          }
          return { result: { on: false } }
        }
      },
      { id: added.id, agent: 'cursor', workspaceId: worktreeKey, cwd: projectDir },
      5020
    )
    expect(compatReply.result).toEqual({ on: false })
    expect(sentPayloads).toHaveLength(2)
    expect(sentPayloads[0]).toHaveProperty('callerPid', 5020)
    expect(sentPayloads[1]).not.toHaveProperty('callerPid')

    // Cross-provider bare-env check: a Claude bot process (PID 5020) requesting `--agent cursor` is still attributed to that bot.
    const claudeBotRecord = makeSessionRecord({
      sessionId: 'sess-claude-bot',
      provider: 'claude',
      workspaceId: worktreeKey,
      launchDirectory: projectDir,
      botId: 'bot-claude',
      ownerPid: 5000,
      ownerStartTimeMs: 1_000
    })
    state.bots = [makeTestBot({ id: 'bot-claude', agent: 'claude', hostMcpServers: false })]
    state.botEnabled = false
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerPid: 5020
        },
        { ...deps, records: [claudeBotRecord] }
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    state.bots = []
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerPid: 5020
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerSessionId: 'sess-unknown-after-last-bot-deleted'
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    // Deleted-bot session records must never fall back to another bot's home or normal project MCP.
    const otherBot = makeTestBot({
      id: 'bot-other',
      folder: 'other',
      folderWorkspaceId: 'fw-shared'
    })
    const deletedRecord = makeSessionRecord({
      sessionId: 'sess-deleted-bot',
      workspaceId: folderWorkspaceKey('fw-shared'),
      botId: 'bot-deleted'
    })
    expect(botOfSessionRecord([otherBot], deletedRecord)).toBeNull()
    const wiring = botStructuredSessionWiring({
      store: () => ({ getBots: () => [otherBot], getRepos: () => [] }),
      bots: { endFirstRun: async () => {}, memory: createBotMemoryRecord(localBotHomeFilesystem) },
      chats: { sourcesAfter: async () => botMemorySourcesOf([]), turnRanSince: async () => false },
      work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
      turnReplied: () => {},
      botsRoot: () => botsRoot
    })
    await expect(wiring.prepareSessionLaunch(deletedRecord, projectDir)).rejects.toThrow(
      'bot_not_found'
    )
    const deletedTools = await wiring.resolveSessionToolServers(deletedRecord, projectDir, false)
    expect(deletedTools.servers).toEqual([])
  })

  it('persists botId and launchDirectory across SQLite store reopen and enforces target/path invariants', async () => {
    const stateDir = join(root, 'journal-state')
    const botsRoot = join(root, 'bots')
    const projectDir = join(root, '项目 Workspace', 'persisted-target')
    await mkdir(projectDir, { recursive: true })
    const bot = makeTestBot({
      id: 'bot-persist',
      folder: 'persist',
      folderWorkspaceId: 'fw-p',
      agent: 'codex'
    })
    const worktreeKey = worktreeWorkspaceKey(composeWorktreeId('repo-p', projectDir))

    const store1 = await openTestAgentSessionRecordStore(stateDir)
    await reservePersistedBotSession(store1, {
      sessionId: 'sess-persisted-1',
      botId: bot.id,
      worktreeKey,
      launchDirectory: projectDir,
      rootDir: root
    })
    await closeTestAgentSessionDatabase(stateDir)

    const store2 = await openTestAgentSessionRecordStore(stateDir)
    const reloaded = store2.getRecord('sess-persisted-1')
    expect(reloaded?.botId).toBe(bot.id)
    expect(reloaded?.launchDirectory).toBe(projectDir)
    expect(
      await resolveAgentSessionLaunchDirectory(
        { store: store2, resolveWorkspacePath: async () => join(botsRoot, 'persist') },
        reloaded!
      )
    ).toBe(projectDir)

    const db = new OrchestrationDb(':memory:')
    databases.push(db)
    const index = createBotChatTreeIndex({
      bots: () => [bot],
      records: () => ({
        getRecord: store2.getConversation,
        listRecords: store2.listConversations
      }),
      db: () => db,
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      inputs: (entry) => ({
        bot: entry,
        workspaceId: folderWorkspaceKey(entry.folderWorkspaceId),
        links: [],
        automationById: new Map(),
        runs: []
      }),
      changed: () => {}
    })
    expect(index.botOfSession('sess-persisted-1')).toBe(bot.id)
    index.dispose()

    await rm(projectDir, { recursive: true, force: true })
    await expect(
      resolveAgentSessionLaunchDirectory(
        { store: store2, resolveWorkspacePath: async () => join(botsRoot, 'persist') },
        reloaded!
      )
    ).rejects.toEqual(agentSessionLaunchFolderMissing(projectDir))
    await closeTestAgentSessionDatabase(stateDir)

    expect(normalizeBotWorkingDirectory('c:/Users/张三/项目 Workspace/app/')).toBe(
      'c:\\Users\\张三\\项目 Workspace\\app'
    )
    expect(() => normalizeBotWorkingDirectory(`/${'a'.repeat(MAX_PATH_LENGTH)}`)).toThrow(
      'bot_working_directory_invalid'
    )
    expect(() =>
      normalizeBotWorkingDirectory('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me')
    ).toThrow('bot_working_directory_invalid')
    expect(
      sameBotHostPath(
        '\\\\wsl.localhost\\Ubuntu\\home',
        '\\\\wsl.localhost\\Ubuntu\\Repo\\Src',
        '\\\\wsl.localhost\\ubuntu\\Repo\\src'
      )
    ).toBe(false)
    expect(
      sameBotHostPath(
        '\\\\wsl.localhost\\Ubuntu\\home',
        '\\\\wsl.localhost\\Ubuntu\\Repo\\Src',
        '\\\\wsl.localhost\\ubuntu\\Repo\\Src'
      )
    ).toBe(true)
    expect(() =>
      validateBotSessionTarget(bot, { workingDirectory: '/external/repo' }, botsRoot)
    ).toThrow('bot_working_directory_requires_workspace')
    const siblingBot = makeTestBot({
      id: 'bot-sibling',
      folder: 'sibling',
      folderWorkspaceId: 'fw-sibling'
    })
    expect(() =>
      validateBotSessionTarget(
        bot,
        { worktree: 'id:folder:fw-sibling', workingDirectory: '/external/repo' },
        { botsRoot, allBots: [bot, siblingBot] }
      )
    ).toThrow('bot_home_not_owned')

    // Symlinked subdirectory inside Bot Home must be physically rejected as an explicit Home-workspace `workingDirectory`.
    const persistHome = botHomeFolder(bot, botsRoot)
    const externalTarget = join(root, 'external-hybrid-target')
    await mkdir(persistHome, { recursive: true })
    await mkdir(externalTarget, { recursive: true })
    await symlink(
      externalTarget,
      join(persistHome, 'linked-out'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(
      preflightBotSessionTarget(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests preflight physical Home cwd check before createSupport.
        {
          bots: { list: () => [bot, siblingBot] },
          resolveRuntimeFileTarget: async () => ({
            worktree: { id: folderWorkspaceKey(bot.folderWorkspaceId), path: persistHome }
          }),
          getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
        } as never,
        bot,
        { workingDirectory: join(persistHome, 'linked-out') },
        botsRoot
      )
    ).rejects.toThrow('bot_home_symlink_escape')

    let closedCount = 0
    const activeBot = { ...bot, chatSessionId: 'sess-persisted-1' }
    const chats = botChatSessions({
      bots: { list: () => [activeBot, siblingBot], setChatSession: async () => activeBot },
      host: async () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises open/reset target checks before send/carry hooks.
        ({
          deps: {
            store: {
              getConversation: () => agentSessionConversationView(reloaded!)
            }
          }
        }) as never,
      preflightTarget: async (_b, target) => {
        if (target?.worktree === 'id:worktree:deleted') {
          throw new Error('worktree_not_found')
        }
      },
      resolveWorkspaceId: async (selector) =>
        selector === 'path:/repo/persisted' ? worktreeKey : selector.replace(/^id:/, ''),
      createChat: async () => {},
      showTab: async () => {},
      closeChat: async () => {
        closedCount += 1
        return { stopped: true }
      },
      dropUnreadMail: async () => {}
    })
    await expect(
      chats.withChat(bot.id, async () => 'ok', {
        worktree: 'path:/repo/persisted',
        workingDirectory: projectDir
      })
    ).resolves.toBe('ok')
    await expect(
      chats.withChat(bot.id, async () => 'ok', {
        worktree: `id:${worktreeKey}`,
        workingDirectory: '/different/dir'
      })
    ).rejects.toThrow('bot_chat_target_conflict')
    await expect(chats.reset(bot.id, { workingDirectory: 'relative/bad' })).rejects.toThrow(
      'bot_working_directory_invalid'
    )
    await expect(chats.reset(bot.id, { worktree: 'id:worktree:deleted' })).rejects.toThrow(
      'worktree_not_found'
    )
    expect(closedCount).toBe(0)

    // Bounded retirement wait + non-blocking controller delete across sibling bots.
    await expect(runHungRetirementTimeoutProbe(worktreeKey)).rejects.toThrow(
      'bot_external_sessions_close_failed'
    )

    const queueHarness = createQueueIsolationHarness(botsRoot, root)
    const pendingDeleteA = queueHarness.controller.delete({ botId: 'bot-a', deleteFolder: false })
    await queueHarness.botARetireEntered
    const updatedB = await queueHarness.controller.update('bot-b', { name: 'Beta Renamed' })
    expect(updatedB.name).toBe('Beta Renamed')
    queueHarness.rejectBotARetire(new Error('bot_external_sessions_close_failed'))
    await expect(pendingDeleteA).rejects.toThrow('bot_external_sessions_close_failed')
    expect(queueHarness.storedBots.has('bot-a')).toBe(true)
    expect(queueHarness.storedBots.get('bot-b')?.name).toBe('Beta Renamed')
  })
})
