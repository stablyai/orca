import { describe, expect, it } from 'vitest'
import { initializeCodexAppServerConnection } from '../codex-app-server-handshake'
import { openBotInstructions } from '../../structured/threads/codex-bot-instruction-open'
import type { CodexInstructionInstallation } from '../../structured/threads/codex-bot-instruction-installation'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { chat, fakeCodex, launch, withKnownVersion } from './codex-shared-server-pool-fixture'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'

const SUPPORTED = 'orca_desktop/0.167.1 (Mac OS 26.5.1; arm64) unknown (orca_desktop; 0.0.0)'
const UNSUPPORTED = 'orca_desktop/0.172.0 (Mac OS 26.5.1; arm64) unknown (orca_desktop; 0.0.0)'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the record before any write; no store call runs here.
const installation = {
  store: { getRecord: () => undefined, updateRecord: async () => undefined },
  snapshot: { digest: 'd'.repeat(64), text: 'policy', botId: 'bot', standing: 's'.repeat(64) },
  account: '/home/a/.codex'
} as unknown as CodexInstructionInstallation

/** The fixture's Codex, whose initialize names `userAgent` as its build; absent: none. */
function codexNamingBuild(userAgent: string | undefined) {
  const { servers, connect: connectFake } = fakeCodex()
  const connect: typeof connectFake = async (...args) => {
    const connection = await connectFake(...args)
    const request = connection.request
    connection.request = async (method, params, options) => {
      const result = await request(method, params, options)
      return method === 'initialize' && userAgent !== undefined ? { userAgent } : result
    }
    return connection
  }
  const pool = new CodexSharedServerPool(
    connect,
    async () => true,
    () => undefined
  )
  return { servers, connect, pool: withKnownVersion(pool) }
}

/** The resumed bot chat's recovery gate, as session open runs it after the real handshake. */
async function gate(connection: CodexAppServerConnection): Promise<string> {
  const handshake = await initializeCodexAppServerConnection(connection, null)
  try {
    openBotInstructions(
      {
        launch: { instructionInstallation: installation, resumeThreadId: 'thread-1' },
        translator: null,
        connection
      },
      {
        sessionId: 'chat',
        fence: 1,
        acquisitionGeneration: 'g',
        signal: new AbortController().signal
      },
      { threadId: 'thread-1' },
      handshake
    )
    return 'opens'
  } catch (error) {
    return error instanceof AgentSessionStartFailure
      ? `refused:${error.fact.instructionRecovery}`
      : `failed:${String(error)}`
  }
}

describe('a resumed bot chat on a shared Codex server sees the server’s real build', () => {
  it.each([
    ['supported', SUPPORTED, 'opens'],
    ['unsupported', UNSUPPORTED, 'refused:unknown'],
    ['missing', undefined, 'refused:unknown']
  ] as const)(
    '%s build: the lease and an own server answer alike',
    async (_case, userAgent, expected) => {
      const { pool, servers, connect } = codexNamingBuild(userAgent)
      const lease = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
      const own = await connect(launch(), chat().handlers)

      expect(await initializeCodexAppServerConnection(lease, null)).toEqual(
        userAgent ? { userAgent } : {}
      )
      expect(await gate(lease)).toBe(expected)
      expect(await gate(own)).toBe(expected)
      // The chat's handshake never reaches the shared Codex a second time.
      expect(servers[0]!.requests.filter(({ method }) => method === 'initialize')).toHaveLength(1)
    }
  )
})
