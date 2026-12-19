import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { QWEN_CODE_LAUNCH_SPEC } from '../../qwen-code/qwen-code-acp-launch-spec'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { HERMES_ACP_DIALECT } from '../acp-dialects/hermes-dialect'
import { acpLookAroundPermission, acpLookAroundToolAllowed } from './acp-tool-free-run'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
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

describe('read-only Look around ACP permission enforcement', () => {
  const options = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' as const },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' as const }
  ]

  it('allows read/search tools and read-only shell commands for Antigravity and Hermes', () => {
    expect(
      acpLookAroundPermission(
        {
          sessionId: 's-1',
          toolCall: { toolCallId: 'c-1', kind: 'read', title: 'read_file' },
          options
        },
        ANTIGRAVITY_ACP_DIALECT
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })

    expect(
      acpLookAroundPermission(
        {
          sessionId: 's-1',
          toolCall: {
            toolCallId: 'c-2',
            kind: 'execute',
            title: 'run_command',
            rawInput: { CommandLine: 'git status' }
          },
          options
        },
        ANTIGRAVITY_ACP_DIALECT
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })

    expect(
      acpLookAroundPermission(
        {
          sessionId: 's-1',
          toolCall: {
            toolCallId: 'c-3',
            kind: 'execute',
            title: 'terminal',
            content: [
              { type: 'content', content: { type: 'text', text: '$ orca bot item list --json' } }
            ]
          },
          options
        },
        HERMES_ACP_DIALECT
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
  })

  it('denies mutating tools, mutating shell commands, and clarify prompts', () => {
    expect(
      acpLookAroundPermission(
        {
          sessionId: 's-1',
          toolCall: { toolCallId: 'c-4', kind: 'edit', title: 'write_file' },
          options
        },
        ANTIGRAVITY_ACP_DIALECT
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    expect(
      acpLookAroundPermission(
        {
          sessionId: 's-1',
          toolCall: {
            toolCallId: 'c-5',
            kind: 'execute',
            title: 'run_command',
            rawInput: { CommandLine: 'git push origin main' }
          },
          options
        },
        ANTIGRAVITY_ACP_DIALECT
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    expect(
      acpLookAroundToolAllowed(
        {
          toolCallId: 'c-6',
          kind: 'execute',
          title: 'terminal',
          content: [{ type: 'content', content: { type: 'text', text: '$ rm -rf /tmp/foo' } }]
        },
        HERMES_ACP_DIALECT
      )
    ).toBe(false)

    expect(
      acpLookAroundPermission(
        {
          sessionId: 's-1',
          toolCall: { toolCallId: 'clarify-1', kind: 'read', title: 'Ask owner' },
          options
        },
        HERMES_ACP_DIALECT
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
  })
})
