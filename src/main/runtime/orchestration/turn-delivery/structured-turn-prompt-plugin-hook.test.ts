import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  PluginHookDeniedError,
  setPluginHookRunner
} from '../../../plugins/hooks/plugin-hook-dispatch'
import { structuredTurnPromptPluginHook } from './structured-turn-prompt-plugin-hook'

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
})
