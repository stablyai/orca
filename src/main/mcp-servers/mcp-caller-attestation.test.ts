import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { connect as connectTcp } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  callMcpConnectWithAttestation,
  type McpConnectRpcCaller
} from '../../cli/mcp/mcp-caller-attestation'
import {
  ALL_MCP_SERVER_WORKSPACES,
  mcpServerWorkspaceKeyOf,
  type McpServerConnection
} from '../../shared/mcp-servers/mcp-servers'
import { RuntimeRpcFailureError } from '../../cli/runtime/connection/types'
import type { Bot } from '../../shared/bot-types'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { worktreeWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { composeWorktreeId } from '../../shared/worktree/id'
import { useBotToolCredentialsRoot } from '../bots/bot-tool-credentials'
import { makeSessionRecord } from '../bots/bot-working-directory.test-fixture'
import { makeTestBot } from '../bots/bot.test-fixture'
import { MCP_HOST_LIST_RELAY_OWNER } from '../bots/tool-relay/bot-tool-relay'
import {
  createMcpCallerAttestationService,
  findLinuxLoopbackClientInode,
  parseDarwinLsofTcpClientPid
} from './mcp-caller-attestation-server'
import { addMcpServers } from './mcp-host-list-add'
import { setMcpServerWorkspaces } from './mcp-host-list'
import { mcpServerConnection } from './mcp-server-connection'

async function createMcpCallerTestHarness(input: {
  hostMcpFolder: string
  projectDir: string
  worktreeKey: string
}) {
  const [added, addedCmd] = await addMcpServers(
    [
      { name: 'linear', url: 'https://mcp.linear.app/mcp', headers: { authorization: 'Bearer s' } },
      { name: 'local-stdio', command: 'node', args: ['-v'] }
    ],
    { nameGiven: true },
    input.hostMcpFolder
  )
  const state: {
    botEnabled: boolean
    bots: Bot[]
    processRows: { pid: number; ppid: number; creationTimeMs?: number }[]
    pauseSecondLookup: (() => Promise<void>) | null
    lookupCalls: number
    grantedOwners: string[]
    generations: Map<string, number>
  } = {
    botEnabled: false,
    bots: [
      makeTestBot({
        id: 'bot-cursor',
        name: 'CursorBot',
        folder: 'cursor-bot',
        folderWorkspaceId: 'fw-cursor',
        agent: 'cursor',
        hostMcpServers: false
      })
    ],
    processRows: [
      { pid: 5000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 5010, ppid: 5000, creationTimeMs: 1_005 },
      { pid: 5020, ppid: 5010, creationTimeMs: 1_010 },
      { pid: 6000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 6010, ppid: 6000, creationTimeMs: 1_010 },
      { pid: 8000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 8010, ppid: 8000, creationTimeMs: 1_015 },
      { pid: 7777, ppid: 1, creationTimeMs: 1_020 }
    ],
    pauseSecondLookup: null,
    lookupCalls: 0,
    grantedOwners: [],
    generations: new Map<string, number>([
      ['bot-cursor', 1],
      [MCP_HOST_LIST_RELAY_OWNER, 1]
    ])
  }
  const botRecord = makeSessionRecord({
    sessionId: 'sess-cursor-bot',
    workspaceId: input.worktreeKey,
    workspaceKind: 'git-worktree',
    botId: 'bot-cursor',
    launchDirectory: input.projectDir,
    provider: 'cursor',
    ownerPid: 5000
  })
  const normalRecord = makeSessionRecord({
    sessionId: 'sess-cursor-normal',
    workspaceId: input.worktreeKey,
    workspaceKind: 'git-worktree',
    provider: 'cursor',
    ownerPid: 6000
  })
  const relay = {
    hostRevocationGeneration: (owner: string) => state.generations.get(owner) ?? 0,
    grant: async (owner: string) => {
      state.grantedOwners.push(owner)
      return { origin: 'http://127.0.0.1:43123', token: `tok-${owner}` }
    }
  }
  let tokenSeq = 0
  const attestationTokens = new Map<string, number>()
  const attestPid = (pid: number): string => {
    const token = `attest-token-${++tokenSeq}-pid-${pid}`
    attestationTokens.set(token, pid)
    return token
  }
  const consumeMcpCallerAttestation = (token: string): number | null => {
    const pid = attestationTokens.get(token) ?? null
    attestationTokens.delete(token)
    return pid
  }
  const runtime = {
    bots: {
      enabled: () => true,
      list: () => state.bots.map((b) => ({ ...b, hostMcpServers: state.botEnabled }))
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    ensureStructuredAgentSessionHost: async () => undefined,
    listLocalTerminalRootProcesses: async () => [
      { rootProcessId: 8000, worktreeId: input.worktreeKey }
    ],
    consumeMcpCallerAttestation
  }
  const deps = {
    folder: input.hostMcpFolder,
    relay,
    consumeAttestation: consumeMcpCallerAttestation,
    records: [botRecord, normalRecord],
    readProcessParents: async () => {
      state.lookupCalls += 1
      if (state.lookupCalls === 2 && state.pauseSecondLookup) {
        await state.pauseSecondLookup()
      }
      return state.processRows
    }
  }
  return { added: added!, addedCmd: addedCmd!, state, runtime, deps, attestPid }
}

describe('MCP bare-env caller attestation', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-mcp-attest-'))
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
    await rm(root, { recursive: true, force: true })
  })

  it('enforces bot opt-in, owner revocation, and loopback TCP attestation across bare-env MCP bridges', async () => {
    const hostMcpFolder = join(root, 'host-mcp')
    const projectDir = join(root, 'project')
    await mkdir(projectDir, { recursive: true })
    const worktreeKey = worktreeWorkspaceKey(composeWorktreeId('repo-1', projectDir))

    const { added, addedCmd, state, runtime, deps, attestPid } = await createMcpCallerTestHarness({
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
          callerAttestation: attestPid(5020)
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    // Missing or forged bare-env attestation fails closed when bots exist.
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerAttestation: 'forged-attestation-token'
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
          callerAttestation: attestPid(7777)
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

    // Verified normal local PTY terminal root (8010 -> 8000, with no structured session record) preserves host MCP access.
    state.lookupCalls = 0
    const ptyToken = attestPid(8010)
    const ptyConn = await mcpServerConnection(
      runtime,
      {
        id: added.id,
        agent: 'cursor',
        workspaceId: worktreeKey,
        cwd: projectDir,
        callerAttestation: ptyToken
      },
      deps
    )
    expect(ptyConn.on).toBe(true)
    expect(state.grantedOwners).toEqual([MCP_HOST_LIST_RELAY_OWNER])

    // Replaying the same single-use attestation token fails closed.
    await expect(
      mcpServerConnection(
        runtime,
        {
          id: added.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerAttestation: ptyToken
        },
        deps
      )
    ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })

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
          callerAttestation: attestPid(5020)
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
      {
        id: added.id,
        agent: 'cursor',
        workspaceId: worktreeKey,
        cwd: projectDir,
        callerAttestation: attestPid(6010)
      },
      deps
    )
    expect(normalConn.on).toBe(true)
    expect(state.grantedOwners).toEqual([MCP_HOST_LIST_RELAY_OWNER, MCP_HOST_LIST_RELAY_OWNER])

    // Once the bot opts in, bare-env bridge binds to bot.id.
    state.botEnabled = true
    state.lookupCalls = 0
    const botConn = await mcpServerConnection(
      runtime,
      {
        id: added.id,
        agent: 'cursor',
        workspaceId: worktreeKey,
        cwd: projectDir,
        callerAttestation: attestPid(5020)
      },
      deps
    )
    expect(botConn.on).toBe(true)
    expect(state.grantedOwners).toEqual([
      MCP_HOST_LIST_RELAY_OWNER,
      MCP_HOST_LIST_RELAY_OWNER,
      'bot-cursor'
    ])

    // Disabling a server for a workspace mid-lookup prevents returning the stale pre-edit server.
    {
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
      const inFlightDisabled = mcpServerConnection(
        runtime,
        {
          id: addedCmd.id,
          agent: 'cursor',
          workspaceId: worktreeKey,
          cwd: projectDir,
          callerAttestation: attestPid(6010)
        },
        deps
      )
      const mcpWorkspaceKey = mcpServerWorkspaceKeyOf(worktreeKey)
      if (!mcpWorkspaceKey) {
        throw new Error('expected mcp workspace key')
      }
      await reachedSecondCheck
      await setMcpServerWorkspaces(
        addedCmd.id,
        { later: true, on: [], off: [mcpWorkspaceKey] },
        { folder: hostMcpFolder }
      )
      releaseSecondCheck()
      state.pauseSecondLookup = null
      await expect(inFlightDisabled).resolves.toEqual({ on: false })
      await setMcpServerWorkspaces(addedCmd.id, ALL_MCP_SERVER_WORKSPACES, {
        folder: hostMcpFolder
      })
    }

    // True in-flight revocation across BOTH relay and non-relay (`stdio` command) exits (attestation consumed once across both lookups).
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
          callerAttestation: attestPid(5020)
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
          callerAttestation: attestPid(5020)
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
          callerAttestation: attestPid(5020)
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
  })

  it('verifies kernel socket ownership parsers and live loopback challenge-response attestation', async () => {
    expect(
      parseDarwinLsofTcpClientPid(
        [
          'p999',
          'n127.0.0.1:41000->127.0.0.1:51234',
          'p5020',
          'n127.0.0.1:51234->127.0.0.1:41000'
        ].join('\n'),
        51234,
        41000,
        999
      )
    ).toBe(5020)
    expect(
      parseDarwinLsofTcpClientPid(
        ['p5020', 'n127.0.0.1:41000->127.0.0.1:51234'].join('\n'),
        51234,
        41000,
        999
      )
    ).toBeNull()
    const linuxTcp = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:C822 0100007F:A028 01 00000000:00000000 00:00000000 00000000  1000        0 98765 1 000 0 0',
      '   1: 0100007F:A028 0100007F:C822 01 00000000:00000000 00:00000000 00000000  1000        0 11111 1 000 0 0'
    ].join('\n')
    expect(findLinuxLoopbackClientInode(linuxTcp, 0xc822, 0xa028, 1000)).toBe(98765)
    expect(findLinuxLoopbackClientInode(linuxTcp, 0xc822, 0xa028, 1001)).toBeNull()

    const attestationService = createMcpCallerAttestationService({
      resolvePeerPid: async () => 5020
    })
    try {
      const sentPayloads: Record<string, unknown>[] = []
      function mockCall(
        method: 'mcpServers.attest',
        params: Record<string, never>
      ): Promise<{ result: { port: number; challenge: string } }>
      function mockCall(
        method: 'mcpServers.connect',
        params: Record<string, unknown>
      ): Promise<{ result: McpServerConnection }>
      async function mockCall(
        method: string,
        payload: Record<string, unknown>
      ): Promise<
        { result: { port: number; challenge: string } } | { result: McpServerConnection }
      > {
        if (method === 'mcpServers.attest') {
          return { result: await attestationService.issueChallenge() }
        }
        sentPayloads.push(payload)
        if ('callerAttestation' in payload) {
          throw new RuntimeRpcFailureError({
            id: 'req-1',
            ok: false,
            error: {
              code: 'invalid_argument',
              message:
                'Invalid params for mcpServers.connect: Unrecognized key: "callerAttestation"'
            }
          })
        }
        return { result: { on: false } }
      }
      const mockClient: McpConnectRpcCaller = { call: mockCall }
      const compatReply = await callMcpConnectWithAttestation(
        mockClient,
        { id: 'srv-1', agent: 'cursor', workspaceId: 'worktree:repo-1:wt', cwd: '/tmp/proj' },
        true
      )
      expect(compatReply.result).toEqual({ on: false })
      expect(sentPayloads).toHaveLength(2)
      expect(typeof sentPayloads[0]?.callerAttestation).toBe('string')
      expect(
        attestationService.consumeAttestation(String(sentPayloads[0]!.callerAttestation))
      ).toBe(5020)
      expect(
        attestationService.consumeAttestation(String(sentPayloads[0]!.callerAttestation))
      ).toBeNull()
      expect(sentPayloads[1]).not.toHaveProperty('callerAttestation')
    } finally {
      attestationService.dispose()
    }

    // Failed loopback proof delegates to the host: hosts with no bots still accept normal callers, while hosts with bots refuse.
    const unidentifiableService = createMcpCallerAttestationService({
      resolvePeerPid: async () => null
    })
    const hostMcpFolder = join(root, 'host-mcp-fallback')
    const projectDir = join(root, 'project-fallback')
    await mkdir(projectDir, { recursive: true })
    const worktreeKey = worktreeWorkspaceKey(composeWorktreeId('repo-fb', projectDir))
    const { addedCmd, state, runtime, deps } = await createMcpCallerTestHarness({
      hostMcpFolder,
      projectDir,
      worktreeKey
    })
    const fallbackClient = (records: typeof deps.records): McpConnectRpcCaller => {
      function call(
        method: 'mcpServers.attest',
        params: Record<string, never>
      ): Promise<{ result: { port: number; challenge: string } }>
      function call(
        method: 'mcpServers.connect',
        params: Record<string, unknown>
      ): Promise<{ result: McpServerConnection }>
      async function call(
        method: string,
        payload: Record<string, unknown>
      ): Promise<
        { result: { port: number; challenge: string } } | { result: McpServerConnection }
      > {
        if (method === 'mcpServers.attest') {
          return { result: await unidentifiableService.issueChallenge() }
        }
        return {
          result: await mcpServerConnection(
            runtime,
            {
              id: String(payload.id),
              agent: String(payload.agent),
              workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : null,
              cwd: typeof payload.cwd === 'string' ? payload.cwd : undefined,
              ...(typeof payload.callerAttestation === 'string'
                ? { callerAttestation: payload.callerAttestation }
                : {})
            },
            { ...deps, records }
          )
        }
      }
      return { call }
    }
    try {
      state.bots = []
      const noBotsReply = await callMcpConnectWithAttestation(
        fallbackClient([]),
        { id: addedCmd.id, agent: 'cursor', workspaceId: worktreeKey, cwd: projectDir },
        true
      )
      expect(noBotsReply.result.on).toBe(true)

      state.bots = [makeTestBot({ id: 'bot-cursor', agent: 'cursor', hostMcpServers: false })]
      await expect(
        callMcpConnectWithAttestation(
          fallbackClient(deps.records),
          { id: addedCmd.id, agent: 'cursor', workspaceId: worktreeKey, cwd: projectDir },
          true
        )
      ).rejects.toMatchObject({ code: 'mcp_server_not_for_caller' })
    } finally {
      unidentifiableService.dispose()
    }

    // Disconnecting an attestation socket aborts its in-flight peer PID resolver signal.
    let lookupStarted!: () => void
    const enteredLookup = new Promise<void>((resolve) => {
      lookupStarted = resolve
    })
    let observedAbortSignal: AbortSignal | undefined
    let abortedPromise!: Promise<void>
    const cancellingService = createMcpCallerAttestationService({
      resolvePeerPid: async (_clientPort, _serverPort, signal) => {
        observedAbortSignal = signal
        abortedPromise = new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve()
          } else {
            signal?.addEventListener('abort', () => resolve(), { once: true })
          }
        })
        lookupStarted()
        await abortedPromise
        return null
      }
    })
    try {
      const issued = await cancellingService.issueChallenge()
      const sock = connectTcp({ host: '127.0.0.1', port: issued.port })
      sock.on('error', () => {})
      await new Promise<void>((resolve, reject) => {
        sock.once('connect', () => {
          sock.write(`${issued.challenge}\n`)
          resolve()
        })
        sock.once('error', reject)
      })
      await enteredLookup
      sock.destroy()
      await abortedPromise
      expect(observedAbortSignal?.aborted).toBe(true)
    } finally {
      cancellingService.dispose()
    }
  })
})
