// CLI wiring for `orca bot reply --file`: timeout, payload, max-files check, and cloud redirect.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'
import {
  CONNECTOR_REPLY_CLOUD_FILES,
  ConnectorReply
} from '../../shared/rpc-contract/connectors/connector-params'
import { BOT_REPLY_HANDLERS } from './bot-reply'

const SESSION_ID = '88888888-8888-4888-8888-888888888888'

describe('bot reply --file CLI wiring', () => {
  let dir: string
  let logs: string[]

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-bot-reply-files-'))
    logs = []
    vi.stubEnv('ORCA_AGENT_SESSION_ID', SESSION_ID)
    vi.stubEnv('ORCA_PANE_KEY', undefined)
    vi.stubEnv('ORCA_AGENT_PANE', undefined)
    vi.stubEnv('ORCA_CLI_CWD', undefined)
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  function runCli(client: HandlerContext['client'], argv: string[]) {
    const parsed = parseArgs(['bot', 'reply', ...argv], [['bot', 'reply']], COMMAND_SPECS)
    return BOT_REPLY_HANDLERS['bot reply']!({
      client,
      cwd: dir,
      json: false,
      flags: parsed.flags
    })
  }

  it('sends valid ConnectorReply payload with 600s timeout, enforces 10-file cap, and redirects cloud chats', async () => {
    const a = join(dir, 'chart.png')
    const b = join(dir, 'report.pdf')
    writeFileSync(a, 'png')
    writeFileSync(b, 'pdf')

    const calls: { method: string; params: unknown; timeoutMs?: number }[] = []
    const localClient = {
      call: async (method: string, params: unknown, opts?: { timeoutMs?: number }) => {
        calls.push({ method, params, timeoutMs: opts?.timeoutMs })
        ConnectorReply.parse(params)
        return {
          id: 'rep-1',
          ok: true as const,
          result: { status: 'posted', place: 'the Feishu DM', local: true, files: 2, posts: 2 },
          _meta: { runtimeId: 'rt-1' }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handler only invokes client.call.
    } as unknown as HandlerContext['client']

    await runCli(localClient, ['--text', 'Here they are.', '--file', a, '--file', b])
    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('connector.reply')
    expect(calls[0]!.timeoutMs).toBeGreaterThanOrEqual(600_000)
    expect(logs.join('\n')).toContain('2 files, one message each, posted to the Feishu DM.')

    await expect(
      runCli(localClient, Array.from({ length: 11 }, () => ['--file', a]).flat())
    ).rejects.toThrow(/up to 10 files/)

    const actCalls: unknown[] = []
    const cloudClient = {
      call: async (method: string, params: unknown) => {
        if (method === 'connector.reply') {
          throw new RuntimeClientError(CONNECTOR_REPLY_CLOUD_FILES, 'redirect')
        }
        actCalls.push({ method, params })
        return {
          id: 'act-1',
          ok: true as const,
          result: { ok: false, refusal: 'stopped_in_test', message: 'cloud direct path reached' },
          _meta: { runtimeId: 'rt-1' }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handler only invokes client.call.
    } as unknown as HandlerContext['client']

    await expect(runCli(cloudClient, ['--file', a])).rejects.toThrow('cloud direct path reached')
    expect(actCalls).toHaveLength(1)
  })
})
