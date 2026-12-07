import { createServer, IncomingMessage, request as httpRequest } from 'node:http'
import { Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, agentHookServer } from '../agent-hook-server'
import type { AgentHookStatusRowMutation } from '../server-types'
import { installFirstWorkRenameHookSubscription } from '../../first-work/first-work-rename-hook-subscription'
import type { FirstWorkBranchRenameDeps } from '../../first-work/first-work-branch-rename'
import { type Body, buildBody, PANE, postHookEvent } from './server.test-fixtures'
import {
  HOOK_REQUEST_MAX_BYTES,
  readRequestBody
} from '../../../../shared/agent-hook-listener/request-body'
import { isHookRequestTruncatedError } from '../../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { respondAfterAgentToolPluginHooks } from '../../tool-events/agent-tool-plugin-hooks'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let root: string
let server: AgentHookServer

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-hook-path-trim-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})

afterEach(() => {
  server.stop()
  rmSync(root, { recursive: true, force: true })
})

function fakeIncomingMessage(headers: Record<string, string>): IncomingMessage {
  const req = new IncomingMessage(new Socket())
  req.headers = headers
  req.destroy = () => req
  return req
}

function stubFirstWorkDeps(onReadSettings: () => void): FirstWorkBranchRenameDeps {
  return {
    getSettings: () => {
      onReadSettings()
      return { autoRenameBranchFromWork: false, branchPrefix: '' }
    },
    getRepo: () => undefined,
    getAgentEnvResolvers: () => undefined,
    getCurrentDisplayName: () => undefined,
    canRenameOrcaCreatedBranch: () => false,
    setDisplayName: () => {},
    setRenameError: () => {},
    resolveWorktreeIdForTab: () => undefined,
    onRenamed: () => {},
    readIncarnation: () => null
  }
}

function postRawHookPath(target: AgentHookServer, body: Body, rawPath: string): Promise<number> {
  const env = target.buildPtyEnv()
  const payload = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: Number(env.ORCA_AGENT_HOOK_PORT),
        method: 'POST',
        path: rawPath,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
        }
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      }
    )
    req.on('error', reject)
    req.end(payload)
  })
}

describe('agent hook server main-path trim', () => {
  it('suppresses no-op row mutations across transient fields and emits on semantic changes', async () => {
    const mutations: AgentHookStatusRowMutation[] = []
    const unsubscribe = server.subscribeStatusRowMutations((mutation) => {
      mutations.push(mutation)
    })

    const first = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'fix bug',
        session_id: '11111111-1111-4111-8111-111111111111'
      })
    )
    expect(first.status).toBe(204)
    expect(first.headers.get('x-orca-tool-hooks')).toBe('0')
    const countAfterFirst = mutations.length
    expect(countAfterFirst).toBeGreaterThanOrEqual(1)

    // Semantic change (tool use) emits a mutation with before and after on the same pane.
    const toolUse = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: 'src/index.ts' },
        session_id: '11111111-1111-4111-8111-111111111111'
      })
    )
    expect(toolUse.status).toBe(204)
    const countAfterToolUse = mutations.length
    expect(countAfterToolUse).toBe(countAfterFirst + 1)
    expect(mutations.at(-1)?.before?.paneKey).toBe(PANE)
    expect(mutations.at(-1)?.after?.paneKey).toBe(PANE)

    // Repeating an identical PreToolUse only advances receivedAt, so no row mutation is emitted.
    const repeat = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: 'src/index.ts' },
        session_id: '11111111-1111-4111-8111-111111111111'
      })
    )
    expect(repeat.status).toBe(204)
    expect(mutations).toHaveLength(countAfterToolUse)

    // Changing a semantic payload field emits a fresh mutation.
    const nextTool = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: 'src/index.ts' },
        session_id: '11111111-1111-4111-8111-111111111111'
      })
    )
    expect(nextTool.status).toBe(204)
    expect(mutations).toHaveLength(countAfterToolUse + 1)

    unsubscribe()
  })

  it('extracts pathnames identically for normal, query-string, and dot-segment hook routes', async () => {
    const queryResponse = await postHookEvent(
      server,
      buildBody({ hook_event_name: 'UserPromptSubmit', prompt: 'with query' }),
      '/hook/claude?source=test&v=1'
    )
    expect(queryResponse.status).toBe(204)
    expect(queryResponse.headers.get('x-orca-tool-hooks')).toBe('0')
    expect(server.getStatusSnapshot().find((row) => row.paneKey === PANE)?.prompt).toBe(
      'with query'
    )

    const dotSegmentStatus = await postRawHookPath(
      server,
      buildBody({ hook_event_name: 'Stop' }),
      '/ignored/../hook/claude'
    )
    expect(dotSegmentStatus).toBe(204)
    expect(server.getStatusSnapshot().find((row) => row.paneKey === PANE)?.state).toBe('done')

    const encodedDotStatus = await postRawHookPath(
      server,
      buildBody({ hook_event_name: 'UserPromptSubmit', prompt: 'encoded dot' }),
      '/%2e/hook/claude'
    )
    expect(encodedDotStatus).toBe(204)
    expect(server.getStatusSnapshot().find((row) => row.paneKey === PANE)?.prompt).toBe(
      'encoded dot'
    )
  })

  it('writes 204 with x-orca-tool-hooks=0 in one writeHead response when no plugin hooks listen', async () => {
    const httpServer = createServer((req, res) => {
      void respondAfterAgentToolPluginHooks(res, 'claude', {}, req.headers, {
        paneKey: PANE,
        worktreeId: 'wt-1',
        hookEventName: 'PreToolUse'
      })
    })
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
    try {
      const address = httpServer.address()
      if (!address || typeof address !== 'object') {
        throw new Error('Expected TCP address')
      }
      const response = await fetch(`http://127.0.0.1:${address.port}/hook/claude`, {
        method: 'POST',
        headers: { Connection: 'close' }
      })
      expect(response.status).toBe(204)
      expect(response.headers.get('x-orca-tool-hooks')).toBe('0')
    } finally {
      httpServer.close()
    }
  })

  it('routes only live working events through the cached first-work rename handler', async () => {
    let settingsReads = 0
    await agentHookServer.start({ env: 'production', userDataPath: join(root, 'orca-singleton') })
    const uninstall = installFirstWorkRenameHookSubscription(
      stubFirstWorkDeps(() => {
        settingsReads += 1
      })
    )
    try {
      // Non-working hooks never trigger the branch rename handler.
      await postHookEvent(agentHookServer, buildBody({ hook_event_name: 'Stop' }))
      await Promise.resolve()
      await Promise.resolve()
      expect(settingsReads).toBe(0)

      // Working hooks run through the lazily cached branch rename module.
      await postHookEvent(
        agentHookServer,
        buildBody({ hook_event_name: 'UserPromptSubmit', prompt: 'first turn' })
      )
      await postHookEvent(
        agentHookServer,
        buildBody({ hook_event_name: 'PreToolUse', tool_name: 'Read' })
      )
      await vi.waitFor(() => expect(settingsReads).toBe(2), { timeout: 10_000 })
    } finally {
      uninstall()
      agentHookServer.stop()
    }
  })
})

describe('readRequestBody', () => {
  it('reads single-chunk, multi-chunk with content-length, form-encoded, and empty bodies', async () => {
    const single = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': '15'
    })
    const singlePromise = readRequestBody(single)
    single.emit('data', Buffer.from('{"hello":"one"}'))
    single.emit('end')
    expect(await singlePromise).toEqual({ hello: 'one' })

    const multi = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': '16'
    })
    const multiPromise = readRequestBody(multi)
    multi.emit('data', Buffer.from('{"hello":'))
    multi.emit('data', Buffer.from('"two"}'))
    multi.emit('end')
    expect(await multiPromise).toEqual({ hello: 'two' })

    const form = fakeIncomingMessage({ 'content-type': 'application/x-www-form-urlencoded' })
    const formPromise = readRequestBody(form)
    form.emit('data', Buffer.from('a=1&b=two'))
    form.emit('end')
    expect(await formPromise).toEqual({ a: '1', b: 'two' })

    const empty = fakeIncomingMessage({ 'content-type': 'application/json' })
    const emptyPromise = readRequestBody(empty)
    empty.emit('end')
    expect(await emptyPromise).toEqual({})
  })

  it('rejects oversized bodies and classifies truncated content-length closes', async () => {
    const big = fakeIncomingMessage({ 'content-type': 'application/json' })
    const bigPromise = readRequestBody(big)
    big.emit('data', Buffer.alloc(HOOK_REQUEST_MAX_BYTES + 1, 97))
    await expect(bigPromise).rejects.toThrow('payload too large')

    const truncated = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': '50'
    })
    const truncatedPromise = readRequestBody(truncated)
    truncated.emit('data', Buffer.from('{"partial":true'))
    truncated.emit('close')
    let caught: unknown
    try {
      await truncatedPromise
    } catch (error) {
      caught = error
    }
    expect(isHookRequestTruncatedError(caught)).toBe(true)
    const bigDeclared = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': String(HOOK_REQUEST_MAX_BYTES)
    })
    const bigDeclaredPromise = readRequestBody(bigDeclared)
    bigDeclared.emit('data', Buffer.from('{"a":'))
    bigDeclared.emit('data', Buffer.from('1}'))
    bigDeclared.emit('close')
    let bigDeclaredError: unknown
    try {
      await bigDeclaredPromise
    } catch (error) {
      bigDeclaredError = error
    }
    expect(isHookRequestTruncatedError(bigDeclaredError)).toBe(true)
  })

  it('short-circuits plugin interest checks on rejected and accepted hooks when before is wanted', async () => {
    const wantsEvents: string[] = []
    const runEvents: string[] = []
    setPluginHookRunner({
      wants: (event) => {
        wantsEvents.push(event)
        return event === 'agent.tool.before'
      },
      run: async (event, payload) => {
        runEvents.push(event)
        return { kind: 'continue', payload }
      }
    })
    const httpServer = createServer((req, res) => {
      const accepted = req.url === '/accepted'
      void respondAfterAgentToolPluginHooks(
        res,
        'claude',
        {
          payload: {
            hook_event_name: 'PreToolUse',
            tool_name: 'Bash',
            tool_input: { command: 'ls' }
          }
        },
        req.headers,
        accepted ? { paneKey: PANE, worktreeId: 'wt-1', hookEventName: 'PreToolUse' } : null
      )
    })
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
    try {
      const address = httpServer.address()
      if (!address || typeof address !== 'object') {
        throw new Error('Expected TCP address')
      }
      const rejected = await fetch(`http://127.0.0.1:${address.port}/rejected`, {
        method: 'POST',
        headers: { Connection: 'close' }
      })
      expect(rejected.status).toBe(204)
      expect(rejected.headers.get('x-orca-tool-hooks')).toBe('1')
      expect(wantsEvents).toEqual(['agent.tool.before'])
      expect(runEvents).toEqual([])

      wantsEvents.length = 0
      const accepted = await fetch(`http://127.0.0.1:${address.port}/accepted`, {
        method: 'POST',
        headers: { Connection: 'close' }
      })
      expect(accepted.status).toBe(204)
      expect(accepted.headers.get('x-orca-tool-hooks')).toBe('1')
      // One interest check in respondAfterAgentToolPluginHooks, one inside notifyPluginHook; never queries agent.tool.after.
      expect(wantsEvents).toEqual(['agent.tool.before', 'agent.tool.before'])
      expect(runEvents).toEqual(['agent.tool.before'])
    } finally {
      setPluginHookRunner(null)
      httpServer.close()
    }
  })
})
