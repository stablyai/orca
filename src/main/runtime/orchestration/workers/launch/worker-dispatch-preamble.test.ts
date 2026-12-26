import { describe, expect, it } from 'vitest'
import { botRulesBlock } from '../../../../bots/turns/bot-preamble'
import { buildDispatchPreamble } from './worker-dispatch-preamble'

const CHAT_WORKER = 'orca_session_id:22222222-2222-4222-8222-222222222222'
const COORD = 'orca_session_id:11111111-1111-4111-8111-111111111111'

describe('Antigravity worker brief and bot preamble', () => {
  it('routes Antigravity chat workers through dispatch-bound MCP tools with no BypassSandbox instruction', () => {
    const brief = buildDispatchPreamble({
      taskId: 'task_42',
      dispatchId: 'ctx_42',
      taskSpec: 'Do the thing.',
      coordinatorHandle: COORD,
      workerHandle: CHAT_WORKER,
      runsInAntigravity: true,
      unreadMail: true,
      canDispatchSubWorkers: true
    })
    expect(brief).toContain('=== REPORTING TOOLS ===')
    expect(brief).toContain('Do NOT use `BypassSandbox: true`')
    expect(brief).toContain('orca_worker_ask({ dispatchId: "ctx_42"')
    expect(brief).toContain('orca_worker_escalate({ dispatchId: "ctx_42", taskId: "task_42"')
    expect(brief).toContain('orca_worker_done({ dispatchId: "ctx_42", taskId: "task_42"')
    expect(brief).toContain('orca_worker_progress({ dispatchId: "ctx_42"')
    expect(brief).toContain('orca_worker_check({ dispatchId: "ctx_42"')
    expect(brief).toContain('orca_worker_reply({ id: "<message_id>"')
    expect(brief).not.toContain('with the terminal sandbox bypassed (`BypassSandbox: true`)')
    expect(brief).not.toContain('orchestration send --from')
  })

  it('omits BypassSandbox guidance from legacy terminal Antigravity workers while leaving other agents unchanged', () => {
    const legacy = buildDispatchPreamble({
      taskId: 'task_43',
      dispatchId: 'ctx_43',
      taskSpec: 'Legacy run.',
      coordinatorHandle: COORD,
      workerHandle: 'term_worker_1',
      runsInAntigravity: true
    })
    expect(legacy).not.toContain('BypassSandbox: true')
    expect(legacy).toContain("does not carry Orca's ACP reporting tools")

    const codex = buildDispatchPreamble({
      taskId: 'task_44',
      dispatchId: 'ctx_44',
      taskSpec: 'Codex run.',
      coordinatorHandle: COORD,
      workerHandle: CHAT_WORKER,
      runsInAntigravity: false
    })
    expect(codex).toContain('=== CLI COMMANDS ===')
    expect(codex).toContain('orchestration send --from')
    expect(codex).not.toContain('orca_worker_done')
  })

  it('tells Antigravity bots to send routine local mail via MCP tools without BypassSandbox or --body-file', () => {
    const block = botRulesBlock('antigravity')
    expect(block).toContain('orca_bot_send_message')
    expect(block).toContain('orca_bot_reply_message')
    expect(block).toContain('orca_bot_check_messages')
    expect(block).toContain('no `--body-file` or `BypassSandbox`')
  })
})
