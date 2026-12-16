// CLI boundary validation tests for `orca lark` handlers.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_TOOLS_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { LARK_CLI_METHOD_NAMES } from '../../shared/rpc-contract/connectors/lark-cli-params'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { LARK_HANDLERS } from './lark'

describe('LARK_HANDLERS', () => {
  const originalSession = process.env.ORCA_AGENT_SESSION_ID
  const originalBotToken = process.env[BOT_TOOLS_TOKEN_ENV]
  let tmpDir: string | undefined

  afterEach(() => {
    if (originalSession === undefined) {
      delete process.env.ORCA_AGENT_SESSION_ID
    } else {
      process.env.ORCA_AGENT_SESSION_ID = originalSession
    }
    if (originalBotToken === undefined) {
      delete process.env[BOT_TOOLS_TOKEN_ENV]
    } else {
      process.env[BOT_TOOLS_TOKEN_ENV] = originalBotToken
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
    vi.restoreAllMocks()
  })

  it('rejects --in-thread on chat ids and invalid --msg-type before calling RPC', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HandlerContext for CLI validation test.
    const base = { client: { call }, json: false, cwd: process.cwd() } as unknown as HandlerContext

    await expect(
      LARK_HANDLERS['lark post']!({
        ...base,
        flags: new Map<string, string | boolean>([
          ['target', 'oc_group_alpha'],
          ['text', 'hello'],
          ['in-thread', true]
        ])
      })
    ).rejects.toThrow('--in-thread')

    await expect(
      LARK_HANDLERS['lark post']!({
        ...base,
        flags: new Map<string, string | boolean>([
          ['target', 'oc_group_alpha'],
          ['text', 'hello'],
          ['msg-type', 'html']
        ])
      })
    ).rejects.toThrow('--msg-type must be one of: card, text')

    expect(call).not.toHaveBeenCalled()
  })

  it('reads --text-file from disk and forwards postId and callerSessionId to lark.post', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-cli-body-'))
    const bodyPath = join(tmpDir, 'reply.md')
    writeFileSync(bodyPath, 'Line 1\nLine 2\n', 'utf-8')
    process.env.ORCA_AGENT_SESSION_ID = 'sess-webhook-run'
    process.env[BOT_TOOLS_TOKEN_ENV] = 'bot-tok-1'

    const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: 'sess-webhook-run' })
    for (const method of LARK_CLI_METHOD_NAMES) {
      expect(
        evidence.envelopeFor(method, { remote: false, mutation: true, requestId: undefined })
      ).toEqual({
        orchestrationCompatibilityEvidence: { agentSessionId: 'sess-webhook-run' }
      })
    }

    const call = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        appId: 'cli_a1b2c3d4e5f60001',
        messageId: 'om_reply_99',
        threadId: 'omt_thread_99',
        format: 'text'
      }
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HandlerContext for CLI handler test.
    const ctx = { client: { call }, json: false, cwd: tmpDir } as unknown as HandlerContext

    await LARK_HANDLERS['lark post']!({
      ...ctx,
      flags: new Map<string, string | boolean>([
        ['target', 'om_msg_100'],
        ['text-file', 'reply.md'],
        ['in-thread', true],
        ['msg-type', 'text']
      ])
    })

    expect(call).toHaveBeenCalledWith(
      'lark.post',
      expect.objectContaining({
        callerSessionId: 'sess-webhook-run',
        botToken: 'bot-tok-1',
        target: 'om_msg_100',
        text: 'Line 1\nLine 2\n',
        inThread: true,
        format: 'text',
        postId: expect.any(String)
      }),
      { timeoutMs: 60_000 }
    )
    expect(logSpy).toHaveBeenCalledWith('Posted om_reply_99 in thread omt_thread_99.')
  })
})
