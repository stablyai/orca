import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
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

  it('reports toolFreeRunStopped instead of providerExited when stopped for tool work', async () => {
    const { session, agent, lifecycleEvents } = await acquireScriptedAcpRun({
      toolFree: true
    })
    agent.on('session/prompt', () => {
      agent.notify('session/update', toolCall)
    })
    session.turns!.dispatch(
      {
        clientMessageId: 'tidy-2',
        prompt: [{ type: 'text', text: 'Tidy your memory' }],
        requestedAt: 1
      },
      'cancel'
    )
    for (let i = 0; i < 5; i++) {
      await tick()
    }
    const ended = lifecycleEvents.find((event) => event.type === 'ended')
    expect(ended).toMatchObject({
      type: 'ended',
      cause: 'unexpected-exit',
      closedByOrca: true,
      failure: { kind: 'toolFreeRunStopped' }
    })
    expect(
      agentSessionFailureWords(ended!.failure!, { agentName: 'Antigravity', surface: 'row' }).text
    ).toBe('Orca stopped Antigravity because it tried to use a tool in a run without tools.')
  })
})
