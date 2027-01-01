import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { asJsonRecord, readNonEmptyString } from '../../app-server/zcode-json-record'
import { zcodeStorageHome } from '../launch/zcode-session-storage'
import { createZcodeForkForRewind } from './zcode-conversation-copy'

// The developer's own saved key must not reach the test.
vi.mock('../../zcode-plan-api-key-store', () => ({ readZcodePlanApiKey: async () => null }))

const root = mkdtempSync(join(tmpdir(), 'orca-zcode-fork-'))
afterEach(() => rmSync(root, { recursive: true, force: true }))

// STA-41602: ZCode's session/fork deletes every file the source session made after the fork point.
it('keeps the files a dropped turn made when a rewind forks the ZCode conversation', async () => {
  const made = join(root, 'extract_manual.py')
  writeFileSync(made, 'print(1)')
  type Message = { role: string; messageId: string; time: { created: number }; makes?: string }
  const sessions = new Map<string, Message[]>([
    [
      'source',
      [
        { role: 'user', messageId: 'u1', time: { created: 1 } },
        { role: 'assistant', messageId: 'a1', time: { created: 2 } },
        { role: 'user', messageId: 'u2', time: { created: 3 } },
        { role: 'assistant', messageId: 'a2', time: { created: 4 }, makes: made }
      ]
    ]
  ])
  const answer = (method: string, params: unknown): unknown => {
    const messages = sessions.get(readNonEmptyString(asJsonRecord(params)?.sessionId) ?? '') ?? []
    const targetId = asJsonRecord(asJsonRecord(params)?.target)?.messageId
    if (method === 'session/messages') {
      return { messages: messages.map(({ makes: _makes, ...info }) => ({ info, parts: [] })) }
    }
    if (method !== 'session/fork') {
      return {}
    }
    const kept = messages.findIndex(({ messageId }) => messageId === targetId) + 1
    for (const { makes } of messages.slice(kept)) {
      if (makes) {
        rmSync(makes, { force: true })
      }
    }
    const forkedSessionId = `fork-${sessions.size}`
    const copies = messages.slice(0, kept).map(({ role, messageId, time }) => ({
      role,
      messageId: `${forkedSessionId}:${messageId}`,
      time
    }))
    const notice = {
      role: 'assistant',
      messageId: `${forkedSessionId}:notice`,
      time: { created: 9 }
    }
    sessions.set(forkedSessionId, [...copies, notice])
    return { forkedSessionId }
  }
  const noop = () => {}
  const connection: ZcodeAppServerConnection = {
    pid: 1,
    closed: false,
    spawned: Promise.resolve(),
    stderrTail: () => '',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double returns the JSON-RPC reply each caller's generic T expects
    request: async <T = unknown>(method: string, params?: unknown) => answer(method, params) as T,
    notify: noop,
    respond: noop,
    respondWithError: noop,
    pauseReading: noop,
    resumeReading: noop,
    close: async () => true,
    forceClose: async () => true
  }
  const fork = createZcodeForkForRewind({
    resolveWorkspacePath: async () => root,
    resolveEnvironment: async () => ({ HOME: root, USERPROFILE: root }),
    resolveCommandSettings: () => ({
      agentCmdOverrides: { zcode: JSON.stringify(process.execPath) }
    }),
    openConnection: () => connection
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fork reads only these three record fields
  const record = {
    accountHome: zcodeStorageHome(join(root, '.zcode')),
    location: { workspaceId: 'w1' },
    providerHandleChain: [
      { handle: { transport: 'zcode-app-server', agent: 'zcode', nativeId: 'source' } }
    ]
  } as unknown as AgentSessionRecord
  const result = await fork({
    record,
    beforeMessage: { sessionId: 'source', uuid: 'u2' },
    rewindOperationId: 'rewind-1'
  })

  expect(existsSync(made)).toBe(true)
  const forked = result.ok ? sessions.get(result.fork.sessionId) : undefined
  expect(forked?.map(({ role, time }) => [role, time.created])).toEqual([
    ['user', 1],
    ['assistant', 2],
    ['assistant', 9]
  ])
})

it('answers official MCP auth requests with -32000 during a fork', async () => {
  const errorCodes: (number | string)[] = []
  const noop = () => {}
  const answer = (method: string): unknown => {
    if (method === 'session/messages') {
      return {
        messages: [{ info: { role: 'user', messageId: 'u1', time: { created: 1 } }, parts: [] }]
      }
    }
    return {}
  }
  const fork = createZcodeForkForRewind({
    resolveWorkspacePath: async () => root,
    resolveEnvironment: async () => ({ HOME: root, USERPROFILE: root }),
    resolveCommandSettings: () => ({
      agentCmdOverrides: { zcode: JSON.stringify(process.execPath) }
    }),
    openConnection: (_launch, handlers) => ({
      pid: 1,
      closed: false,
      spawned: Promise.resolve(),
      stderrTail: () => '',
      request: async <T = unknown>(method: string) => {
        if (method === 'session/resume') {
          handlers?.onRequest?.('interaction/requestOfficialMcpAuthHeaders', {}, 42)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double returns the JSON-RPC reply each caller's generic T expects
        return answer(method) as T
      },
      notify: noop,
      respond: noop,
      respondWithError: (_id, code) => {
        errorCodes.push(code)
      },
      pauseReading: noop,
      resumeReading: noop,
      close: async () => true,
      forceClose: async () => true
    })
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fork reads only these three record fields
  const record = {
    accountHome: zcodeStorageHome(join(root, '.zcode')),
    location: { workspaceId: 'w1' },
    providerHandleChain: [
      { handle: { transport: 'zcode-app-server', agent: 'zcode', nativeId: 'source' } }
    ]
  } as unknown as AgentSessionRecord

  await fork({
    record,
    beforeMessage: { sessionId: 'source', uuid: 'u1' },
    rewindOperationId: 'rewind-mcp-auth'
  })

  expect(errorCodes).toEqual([-32000])
})
