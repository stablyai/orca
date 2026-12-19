// CLI boundary validation tests for `orca lark` handlers.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_TOOLS_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV
} from '../../shared/orchestration/orchestration-compatibility-evidence'
import { LARK_CLI_METHOD_NAMES } from '../../shared/rpc-contract/connectors/lark-cli-params'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { LARK_HANDLERS } from './lark'

describe('LARK_HANDLERS', () => {
  const originalSession = process.env.ORCA_AGENT_SESSION_ID
  const originalBotToken = process.env[BOT_TOOLS_TOKEN_ENV]
  const originalHostKind = process.env[ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]
  const originalHostId = process.env[ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]
  const originalHostInc = process.env[ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]
  let tmpDir: string | undefined

  afterEach(() => {
    const restoreEnv = (key: string, value: string | undefined) => {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    restoreEnv('ORCA_AGENT_SESSION_ID', originalSession)
    restoreEnv(BOT_TOOLS_TOKEN_ENV, originalBotToken)
    restoreEnv(ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV, originalHostKind)
    restoreEnv(ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV, originalHostId)
    restoreEnv(ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV, originalHostInc)
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
    vi.restoreAllMocks()
  })

  it('rejects --in-thread on chat ids, invalid --msg-type, and non-bot / WSL sessions before calling RPC', async () => {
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

    delete process.env.ORCA_AGENT_SESSION_ID
    await expect(
      LARK_HANDLERS['lark chats']!({ ...base, flags: new Map<string, string | boolean>() })
    ).rejects.toThrow("isn't a bot's chat")

    // Must fail before reading --text-file / stdin when caller evidence is absent.
    await expect(
      LARK_HANDLERS['lark post']!({
        ...base,
        flags: new Map<string, string | boolean>([
          ['target', 'oc_group_alpha'],
          ['text-file', '-']
        ])
      })
    ).rejects.toThrow("isn't a bot's chat")

    process.env.ORCA_AGENT_SESSION_ID = 'sess-wsl-run'
    process.env[BOT_TOOLS_TOKEN_ENV] = 'bot-tok-wsl'
    process.env[ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV] = 'wsl'
    process.env[ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV] = 'host-1'
    process.env[ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV] = 'Ubuntu'
    const wslEvidence = new OrchestrationRequestEvidence({
      ORCA_AGENT_SESSION_ID: 'sess-wsl-run',
      [BOT_TOOLS_TOKEN_ENV]: 'bot-tok-wsl',
      [ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]: 'wsl',
      [ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]: 'host-1',
      [ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]: 'Ubuntu'
    })
    for (const method of LARK_CLI_METHOD_NAMES) {
      expect(
        wslEvidence.envelopeFor(method, { remote: false, mutation: true, requestId: undefined })
      ).toEqual({})
    }
    await expect(
      LARK_HANDLERS['lark chats']!({ ...base, flags: new Map<string, string | boolean>() })
    ).rejects.toThrow("isn't a bot's chat")

    expect(call).not.toHaveBeenCalled()
  })

  it('reads --text-file from disk, attaches session evidence, and forwards botToken and postId', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-cli-body-'))
    const bodyPath = join(tmpDir, 'reply.md')
    writeFileSync(bodyPath, 'Line 1\nLine 2\n', 'utf-8')
    delete process.env[ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV]
    delete process.env[ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV]
    delete process.env[ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV]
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
