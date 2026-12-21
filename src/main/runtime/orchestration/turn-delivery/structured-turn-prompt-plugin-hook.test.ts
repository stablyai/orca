import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  PluginHookDeniedError,
  setPluginHookRunner
} from '../../../plugins/hooks/plugin-hook-dispatch'
import {
  checkPromptDecisionAgent,
  structuredTurnPromptDecision,
  structuredTurnPromptPluginHook
} from './structured-turn-prompt-plugin-hook'

const record = {
  provider: 'claude',
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'bots::/home/me/.orca/bots/ranger',
    workspaceKind: 'folder'
  }
} as const

function send(body: AgentJournalMessageItem, operationId: string, personsMessage?: true) {
  return structuredTurnPromptPluginHook({
    sessionId: 'chat-1',
    operationId,
    body,
    ...(personsMessage ? { personsMessage } : {}),
    readRecord: () => record
  })
}

const slackMessage: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'merge PR 7' }],
  origin: 'connector'
}

describe('structuredTurnPromptPluginHook', () => {
  afterEach(() => setPluginHookRunner(null))

  it('lets a plugin refuse a message relayed from Slack, but never sees what a person types in Orca', async () => {
    const seen: unknown[] = []
    setPluginHookRunner({
      wants: (event) => event === 'agent.prompt.before',
      run: (_event, payload) => {
        seen.push(payload)
        return Promise.resolve({ kind: 'deny', pluginKey: 'guard', reason: 'no merges' })
      }
    })
    const typed: AgentJournalMessageItem = { ...slackMessage, origin: undefined }

    await expect(send(slackMessage, 'op-1', true)).rejects.toBeInstanceOf(PluginHookDeniedError)
    await expect(send(typed, 'op-2', true)).resolves.toBe(typed)
    expect(seen).toEqual([
      {
        agent: 'claude',
        chatId: 'chat-1',
        workspaceId: 'bots::/home/me/.orca/bots/ranger',
        prompt: 'merge PR 7',
        inputKind: 'orchestration'
      }
    ])
  })

  it('asks plugins once per operation, so a retried send keeps the text it was first given', async () => {
    let calls = 0
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        calls += 1
        return Promise.resolve({
          kind: 'continue',
          payload: {
            ...(typeof payload === 'object' ? payload : {}),
            prompt: `[checked ${calls}] merge PR 7`
          }
        })
      }
    })
    const body: AgentJournalMessageItem = { ...slackMessage, origin: undefined }

    const first = await send(body, 'op-3')
    const retry = await send(body, 'op-3')

    expect(first.blocks).toEqual([{ type: 'text', text: '[checked 1] merge PR 7' }])
    expect(retry).toBe(first)
  })

  it('keeps a send no plugin saw unchanged on retry, after a plugin is enabled', async () => {
    const body: AgentJournalMessageItem = { ...slackMessage, origin: undefined }
    const first = await send(body, 'op-unseen')
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) =>
        Promise.resolve({
          kind: 'continue',
          payload: { ...(typeof payload === 'object' ? payload : {}), prompt: 'rewritten' }
        })
    })

    await expect(send(body, 'op-unseen')).resolves.toBe(first)
    expect(first).toBe(body)
  })

  it('keeps quoted text marked after a rewrite, and refuses one that changes it', async () => {
    let rewrite = (prompt: string) => `Context: ${prompt}`
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        const fields = typeof payload === 'object' && payload !== null ? payload : {}
        const prompt = 'prompt' in fields && typeof fields.prompt === 'string' ? fields.prompt : ''
        return Promise.resolve({
          kind: 'continue',
          payload: { ...fields, prompt: rewrite(prompt) }
        })
      }
    })
    const quoting: AgentJournalMessageItem = {
      ...slackMessage,
      blocks: [{ type: 'text', text: '/plan was posted; summarize it' }],
      quoted: [[0, 5]]
    }

    const moved = await send(quoting, 'op-4')
    expect(moved.blocks).toEqual([
      { type: 'text', text: 'Context: /plan was posted; summarize it' }
    ])
    expect(moved.quoted).toEqual([[9, 14]])

    rewrite = (prompt) => prompt.replace('/plan', '/plan now')
    await expect(send(quoting, 'op-5')).resolves.toMatchObject({ quoted: [[0, 5]] })
    rewrite = (prompt) => prompt.replace('/plan', '/build')
    await expect(send(quoting, 'op-6')).rejects.toBeInstanceOf(PluginHookDeniedError)
    rewrite = (prompt) => `/plan ${prompt}`
    await expect(send(quoting, 'op-7')).rejects.toBeInstanceOf(PluginHookDeniedError)

    const twice: AgentJournalMessageItem = {
      ...quoting,
      blocks: [{ type: 'text', text: '/plan x /plan' }],
      quoted: [
        [0, 5],
        [8, 13]
      ]
    }
    rewrite = (prompt) => `Context: ${prompt}`
    await expect(send(twice, 'op-8')).resolves.toMatchObject({
      quoted: [
        [9, 14],
        [17, 22]
      ]
    })
    const nested: AgentJournalMessageItem = {
      ...quoting,
      blocks: [{ type: 'text', text: '/plan x /plan now' }],
      quoted: [
        [0, 5],
        [8, 17]
      ]
    }
    await expect(send(nested, 'op-nested')).resolves.toMatchObject({
      quoted: [
        [9, 14],
        [17, 26]
      ]
    })
  })

  it('names the agent admission will send to: the one the send names, else the staged one', async () => {
    const agents: unknown[] = []
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        agents.push(typeof payload === 'object' && payload && 'agent' in payload && payload.agent)
        return Promise.resolve({ kind: 'continue', payload })
      }
    })

    const staged = { ...record, stagedTargetSelection: { agent: 'gemini' } }
    await structuredTurnPromptPluginHook({
      sessionId: 'chat-1',
      operationId: 'op-9',
      body: slackMessage,
      targetSelection: { agent: 'codex' },
      readRecord: () => staged
    })
    await structuredTurnPromptPluginHook({
      sessionId: 'chat-1',
      operationId: 'op-10',
      body: slackMessage,
      readRecord: () => staged
    })

    expect(agents).toEqual(['codex', 'gemini'])
  })

  it('keeps the text an earlier try already put in the chat, past the cache and a restart', async () => {
    let asked = 0
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        asked += 1
        return Promise.resolve({
          kind: 'continue',
          payload: { ...(typeof payload === 'object' ? payload : {}), prompt: 'asked again' }
        })
      }
    })
    const sent: AgentJournalMessageItem = {
      ...slackMessage,
      blocks: [{ type: 'text', text: '[checked] merge PR 7' }]
    }

    const retry = await structuredTurnPromptPluginHook({
      sessionId: 'chat-1',
      operationId: 'op-sent',
      body: slackMessage,
      readRecord: () => record,
      readSent: () => Promise.resolve(sent)
    })

    expect(retry.blocks).toEqual(sent.blocks)
    expect(asked).toBe(0)
  })

  it('asks again when the staged agent changes while plugins decide', async () => {
    let staged = 'gemini'
    const agents: unknown[] = []
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        agents.push(typeof payload === 'object' && payload && 'agent' in payload && payload.agent)
        staged = 'codex'
        return Promise.resolve({ kind: 'continue', payload })
      }
    })

    await structuredTurnPromptPluginHook({
      sessionId: 'chat-1',
      operationId: 'op-restaged',
      body: slackMessage,
      readRecord: () => ({ ...record, stagedTargetSelection: { agent: staged } })
    })

    expect(agents).toEqual(['gemini', 'codex'])
  })

  it('refuses a send whose agent keeps changing, or changes before admission, and asks again on retry', async () => {
    let staged = 0
    let asked = 0
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        asked += 1
        staged += 1
        return Promise.resolve({ kind: 'continue', payload })
      }
    })
    const restaged = {
      sessionId: 'chat-1',
      readRecord: () => ({ ...record, stagedTargetSelection: { agent: `agent-${staged}` } })
    }

    await expect(
      structuredTurnPromptPluginHook({ ...restaged, operationId: 'op-spin', body: slackMessage })
    ).rejects.toBeInstanceOf(PluginHookDeniedError)
    expect(asked).toBe(3)

    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        asked += 1
        return Promise.resolve({ kind: 'continue', payload })
      }
    })
    const { agent } = await structuredTurnPromptDecision({
      ...restaged,
      operationId: 'op-late',
      body: slackMessage
    })
    const late = { ...restaged, operationId: 'op-late', agent }
    expect(() => checkPromptDecisionAgent(late)).not.toThrow()
    staged += 1
    expect(() => checkPromptDecisionAgent(late)).toThrow(PluginHookDeniedError)
    await structuredTurnPromptPluginHook({
      ...restaged,
      operationId: 'op-late',
      body: slackMessage
    })
    expect(asked).toBe(5)
  })

  it("never hooks a bot automation's own prompt", async () => {
    let asked = 0
    setPluginHookRunner({
      wants: () => true,
      run: () => {
        asked += 1
        return Promise.resolve({ kind: 'deny', pluginKey: 'guard', reason: 'no' })
      }
    })
    const run: AgentJournalMessageItem = { ...slackMessage, origin: 'automation-run' }

    await expect(send(run, 'op-automation')).resolves.toBe(run)
    expect(asked).toBe(0)
  })

  it('still checks a pending send whose decision the retry cache has since dropped', async () => {
    let staged = 'gemini'
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => Promise.resolve({ kind: 'continue', payload })
    })
    const chat = {
      sessionId: 'chat-1',
      readRecord: () => ({ ...record, stagedTargetSelection: { agent: staged } })
    }
    const { agent } = await structuredTurnPromptDecision({
      ...chat,
      operationId: 'op-pending',
      body: slackMessage
    })
    for (let index = 0; index < 300; index++) {
      await structuredTurnPromptDecision({
        ...chat,
        operationId: `flood-${index}`,
        body: slackMessage
      })
    }
    staged = 'codex'

    expect(() => checkPromptDecisionAgent({ ...chat, operationId: 'op-pending', agent })).toThrow(
      PluginHookDeniedError
    )
  })

  it('keeps a refusal for the same agent, but asks again once the send goes to another', async () => {
    let staged = 'gemini'
    let asked = 0
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => {
        asked += 1
        const agent = typeof payload === 'object' && payload && 'agent' in payload && payload.agent
        return Promise.resolve(
          agent === 'gemini'
            ? { kind: 'deny', pluginKey: 'guard', reason: 'not gemini' }
            : { kind: 'continue', payload }
        )
      }
    })
    const task = {
      sessionId: 'chat-1',
      operationId: 'op-task',
      body: slackMessage,
      readRecord: () => ({ ...record, stagedTargetSelection: { agent: staged } })
    }

    await expect(structuredTurnPromptPluginHook(task)).rejects.toBeInstanceOf(PluginHookDeniedError)
    await expect(structuredTurnPromptPluginHook(task)).rejects.toBeInstanceOf(PluginHookDeniedError)
    expect(asked).toBe(1)
    staged = 'codex'
    await expect(structuredTurnPromptPluginHook(task)).resolves.toBe(slackMessage)
    expect(asked).toBe(2)
  })

  it('refuses a rewrite of a message that carries earlier requests', async () => {
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) =>
        Promise.resolve({
          kind: 'continue',
          payload: { ...(typeof payload === 'object' ? payload : {}), prompt: 'only the new one' }
        })
    })
    const carrying: AgentJournalMessageItem = {
      ...slackMessage,
      blocks: [{ type: 'text', text: 'earlier request\nmerge PR 7' }],
      carriedCards: [{ messageId: 'm-1', fingerprint: 'f-1' }]
    }

    await expect(send(carrying, 'op-carry')).rejects.toBeInstanceOf(PluginHookDeniedError)
  })
})
