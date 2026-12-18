// CLI wiring for `topo bot reply --file`: timeout, payload, max-files check, and cloud redirect.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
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
    dir = mkdtempSync(join(tmpdir(), 'topo-bot-reply-files-'))
    logs = []
    vi.stubEnv('TOPO_AGENT_SESSION_ID', SESSION_ID)
    vi.stubEnv('TOPO_PANE_KEY', undefined)
    vi.stubEnv('TOPO_AGENT_PANE', undefined)
    vi.stubEnv('TOPO_CLI_CWD', undefined)
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  function runCli(client: RuntimeClient, argv: string[]) {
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

    const localClient = new RuntimeClient(dir)
    const localCall = vi.spyOn(localClient, 'call').mockImplementation(async (_method, params) => {
      ConnectorReply.parse(params)
      return {
        id: 'rep-1',
        ok: true,
        result: { status: 'posted', place: 'the Feishu DM', local: true, files: 2, posts: 2 },
        _meta: { runtimeId: 'rt-1' }
      }
    })

    await runCli(localClient, ['--text', 'Here they are.', '--file', a, '--file', b])
    expect(localCall).toHaveBeenCalledTimes(1)
    expect(localCall.mock.calls[0]![0]).toBe('connector.reply')
    expect(localCall.mock.calls[0]![2]?.timeoutMs).toBeGreaterThanOrEqual(600_000)
    expect(logs.join('\n')).toContain('2 files, one message each, posted to the Feishu DM.')

    await expect(
      runCli(localClient, Array.from({ length: 11 }, () => ['--file', a]).flat())
    ).rejects.toThrow(/up to 10 files/)

    const cloudClient = new RuntimeClient(dir)
    const cloudCall = vi.spyOn(cloudClient, 'call').mockImplementation(async (method) => {
      if (method === 'connector.reply') {
        throw new RuntimeClientError(CONNECTOR_REPLY_CLOUD_FILES, 'redirect')
      }
      return {
        id: 'act-1',
        ok: true,
        result: { ok: false, refusal: 'stopped_in_test', message: 'cloud direct path reached' },
        _meta: { runtimeId: 'rt-1' }
      }
    })

    await expect(runCli(cloudClient, ['--file', a])).rejects.toThrow('cloud direct path reached')
    expect(cloudCall.mock.calls.map(([method]) => method)).toEqual([
      'connector.reply',
      'connector.act'
    ])
  })
})
