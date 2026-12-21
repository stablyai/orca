import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { QWEN_CODE_LAUNCH_SPEC } from '../../qwen-code/qwen-code-acp-launch-spec'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import { acpRunRequests } from './acp-tool-free-run'
import type { AcpStructuredChild } from './children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

const Settlement = z.object({ kind: z.literal('settlement'), resolution: z.unknown() })
afterEach(removeScriptedAcpRunFolders)

const permission = {
  sessionId: 'agent-1',
  toolCall: { toolCallId: 'call-1', title: 'Write MEMORY.md' },
  options: [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
  ]
}
const toolCall = {
  sessionId: 'agent-1',
  update: {
    sessionUpdate: 'tool_call',
    toolCallId: 'call-1',
    title: 'Edit MEMORY.md',
    kind: 'edit'
  }
}

describe('an OpenCode Look around ACP run', () => {
  it('cancels permission answers while the session is unready or not accepting requests', async () => {
    const spec = acpLaunchSpecFor('opencode2')!
    const prompts = new AcpStructuredPrompts(
      () => null,
      () => false
    )
    const request = {
      sessionId: 'look',
      toolCall: { toolCallId: 'read', kind: 'read' as const },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' as const }]
    }
    const context = { id: 1, signal: new AbortController().signal }
    const states = [
      null,
      { lane: null, turns: null },
      { lane: {}, turns: { acceptsRequests: false } }
    ]
    for (const state of states) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the readiness fields of the synthetic child are read.
      const child = state as AcpStructuredChild | null
      const { onPermission } = acpRunRequests(
        { spec, readOnly: 'look-around' },
        () => child,
        prompts
      )
      expect(await onPermission(request, context)).toEqual({ outcome: { outcome: 'cancelled' } })
    }
  })

  it('checks direct shell commands and accepts an opaque Code Mode request', async () => {
    const spec = acpLaunchSpecFor('opencode2')!
    const { agent } = await acquireScriptedAcpRun({
      toolFree: false,
      readOnly: 'look-around',
      spec,
      permissionMode: 'full-access'
    })
    const call = (
      toolCall: { name: string; kind: string; rawInput?: Record<string, unknown> },
      id: number
    ) =>
      agent.request(id, 'session/request_permission', {
        ...permission,
        toolCall: { toolCallId: `call-${id}`, title: toolCall.name, ...toolCall }
      })
    const answers = [
      await call(
        { name: 'shell', kind: 'execute', rawInput: { command: 'git status --short' } },
        10
      ),
      await call(
        { name: 'shell', kind: 'execute', rawInput: { command: 'git status --output=file' } },
        11
      ),
      await call(
        {
          name: 'execute',
          kind: 'other',
          rawInput: { code: 'return tools.shell({ command: "git status" })' }
        },
        12
      ),
      await call({ name: 'write', kind: 'edit', rawInput: { path: 'notes.md' } }, 13),
      await call({ name: 'webfetch', kind: 'fetch', rawInput: { url: 'https://example.com' } }, 14)
    ]
    expect(answers.map((answer) => answer.result)).toEqual([
      { outcome: { outcome: 'selected', optionId: 'allow' } },
      { outcome: { outcome: 'selected', optionId: 'deny' } },
      { outcome: { outcome: 'selected', optionId: 'allow' } },
      { outcome: { outcome: 'selected', optionId: 'deny' } },
      { outcome: { outcome: 'selected', optionId: 'deny' } }
    ])
  })

  it('interrupts the look if an edit reaches its transcript', async () => {
    const { session, child, agent, settled } = await acquireScriptedAcpRun({
      toolFree: false,
      readOnly: 'look-around',
      spec: acpLaunchSpecFor('opencode2')!
    })
    child.proveClose = () => new Promise(() => {})
    agent.on('session/prompt', (frame) => {
      agent.notify('session/update', toolCall)
      setImmediate(() => agent.reply(frame, { stopReason: 'end_turn' }))
    })
    session.turns!.dispatch(
      {
        clientMessageId: 'look-1',
        prompt: [{ type: 'text', text: 'Look around' }],
        requestedAt: 1
      },
      'cancel'
    )
    for (let i = 0; i < 5; i++) {
      await tick()
    }
    expect(settled).toEqual([
      {
        clientMessageId: 'look-1',
        providerIdentity: { provider: 'orca', clientMessageId: 'look-1' }
      }
    ])
    expect(session.journalClosed).not.toBeNull()
  })
})

describe('a tool-free ACP run', () => {
  it('starts in its own folder and refuses every request', async () => {
    const { child, agent, botFolder, runFolder } = await acquireScriptedAcpRun({ toolFree: true })
    expect(child.launch.cwd).toBe(runFolder)
    expect(await readdir(runFolder)).toEqual([])
    const answer = await agent.request(1, 'session/request_permission', permission)
    expect(answer.result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    const write = await agent.request(2, 'fs/write_text_file', {
      sessionId: 'agent-1',
      path: join(botFolder, 'MEMORY.md'),
      content: 'x'
    })
    expect(write.error?.code).toBe(-32601)
  })

  it('asks even when the chat chose full access, on an agent that enforces its own modes', async () => {
    const { configured } = await acquireScriptedAcpRun({
      toolFree: true,
      spec: QWEN_CODE_LAUNCH_SPEC,
      permissionMode: 'full-access'
    })
    expect(configured).toEqual(['default'])
  })

  it('ends its turn interrupted at its first tool call, so a reply it still sends settles nothing', async () => {
    const { session, child, agent, settled, steps } = await acquireScriptedAcpRun({
      toolFree: true
    })
    // The process outlives the stop, as a real agent's does until it is killed.
    child.proveClose = () => new Promise(() => {})
    agent.on('session/prompt', (frame) => {
      agent.notify('session/update', toolCall)
      setImmediate(() => agent.reply(frame, { stopReason: 'end_turn' }))
    })
    session.turns!.dispatch(
      {
        clientMessageId: 'tidy-1',
        prompt: [{ type: 'text', text: 'Tidy your memory' }],
        requestedAt: 1
      },
      'cancel'
    )
    for (let i = 0; i < 5; i++) {
      await tick()
    }
    const settlements = steps.flatMap((step) => {
      const read = Settlement.safeParse(step)
      return read.success ? [read.data.resolution] : []
    })
    expect(settlements).toEqual([
      expect.objectContaining({
        ending: expect.objectContaining({
          turns: 'running',
          end: expect.objectContaining({ state: 'interrupted' })
        })
      })
    ])
    expect(settled).toEqual([
      {
        clientMessageId: 'tidy-1',
        providerIdentity: { provider: 'orca', clientMessageId: 'tidy-1' }
      }
    ])
    expect(session.journalClosed).not.toBeNull()
  })

  it('leaves a chat in its own folder, with its chosen mode and its tool calls', async () => {
    const { child, agent, botFolder, settled } = await acquireScriptedAcpRun({ toolFree: false })
    expect(child.launch.cwd).toBe(botFolder)
    agent.notify('session/update', toolCall)
    await tick()
    expect(settled).toEqual([])
    const chat = await acquireScriptedAcpRun({
      toolFree: false,
      spec: QWEN_CODE_LAUNCH_SPEC,
      permissionMode: 'full-access'
    })
    expect(chat.configured).toEqual(['yolo'])
  })
})
