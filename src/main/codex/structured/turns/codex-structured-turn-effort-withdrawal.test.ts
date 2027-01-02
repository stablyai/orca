import { expect, it } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { readLiveCodexSessionOptions } from '../catalog/codex-structured-session-options'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { dispatchCodexTurn, startCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { recordAgentSessionRanOptions } from '../../../runtime/agent-session/records/agent-session-record-options'
import { compileCodexMessageOptions } from '#shared/agent-session/options/codex-message-compiler'

const MODEL = 'gpt-6.3-astra'

async function catalog(levels: string[]) {
  const store = new AgentModelCatalogStore()
  const supportedReasoningEfforts = levels.map((reasoningEffort) => ({ reasoningEffort }))
  const { models } = await listCodexModelPages(async () => ({
    data: [{ model: MODEL, supportedReasoningEfforts }],
    nextCursor: null
  }))
  store.recordSuccess('account', 'codex', { models, origin: 'probe', complete: true }, 'discovery')
  return {
    store,
    fingerprint: 'account',
    accountHomePath: '/codex',
    read: () => store.get('account')
  }
}

async function openChat(levels: string[], last: string | null) {
  const sent: (Record<string, unknown> | undefined)[] = []
  const host: CodexTurnHost = {
    threadId: 'thread',
    options: new Map([['model', MODEL]]),
    reportedOptions: { model: MODEL, effort: 'high' },
    appliedTurnOptions: { model: MODEL, ...(last ? { effort: last } : {}) },
    appliedTurnInputOptions: { model: MODEL },
    catalogAccess: await catalog(levels),
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      request: async (_method, params) => {
        sent.push(params)
        return { turn: { id: 'turn' } }
      }
    }
  }
  return { host, sent }
}

type Withdrawal = [
  name: string,
  last: string | null,
  levels: string[],
  runs: (string | undefined)[],
  saved: string | undefined
]

it.each<Withdrawal>([
  ['two successive withdrawals', 'high', ['low', 'medium'], ['medium', 'low'], 'medium'],
  ['an opening effort stays unsaved', null, ['low'], ['low'], undefined],
  ['no replacement clears the override', 'low', ['high'], [undefined], undefined]
])('same model: %s', async (_name, last, levels, runs, saved) => {
  const { host, sent } = await openChat(levels, last)
  const picked = last ?? 'high'
  const unpicked: Record<string, string> = { model: MODEL }
  let chats: AgentSessionRecord[] = [unpicked, { ...unpicked, effort: picked }].map((options) => ({
    ...agentSessionRecordFixture(),
    options
  }))
  for (const effort of runs) {
    if (sent.length) {
      host.catalogAccess = await catalog(['low'])
    }
    if (last) {
      const before = host.appliedTurnOptions?.effort
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only catalog fields are read.
      const liveHost = host as unknown as CodexSession
      const live = await readLiveCodexSessionOptions(liveHost, undefined)
      expect(live.current.effort).toBe(effort)
      expect(host.appliedTurnOptions?.effort).toBe(before)
    }
    const executionOptions = { model: MODEL }
    const turnOptions = compileCodexMessageOptions(
      captureCodexMessageCompilerInputs(host),
      executionOptions
    )
    expect(turnOptions).toEqual({ model: MODEL })
    const outcome = await dispatchCodexTurn(
      host,
      {
        sessionId: chats[0].sessionId,
        clientMessageId: 'message',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
        executionOptions,
        turnOptions
      },
      1000
    )
    // Codex echoed the message, so the next one does not wait for this turn to open.
    host.dispatchEchoes.settle('message')
    expect(sent.at(-1)).not.toHaveProperty('effort')
    expect(sent.at(-1)?.collaborationMode).toMatchObject({
      settings: { model: MODEL, reasoning_effort: effort ?? null }
    })
    expect(host.appliedTurnOptions?.effort).toBe(last ? effort : undefined)
    chats = chats.map((record) =>
      recordAgentSessionRanOptions(record, {
        sessionId: record.sessionId,
        fence: record.lease.runtimeFence,
        model: MODEL,
        options: 'ranOptions' in outcome ? { ...outcome.ranOptions } : {},
        models: undefined,
        now: 3_000
      })
    )
  }
  expect(sent).toHaveLength(runs.length)
  expect(chats.map(({ options }) => options?.effort)).toEqual([saved, picked])
})

it.each<[Error, string | undefined]>([
  [new CodexAppServerRequestError('turn/start', -32602, 'refused'), 'high'],
  [new Error('transport lost'), undefined]
])('handles a withdrawn effort after %s', async (error, expected) => {
  const { host } = await openChat(['medium'], 'high')
  host.connection.request = async () => {
    throw error
  }
  const turn = startCodexTurn(host, {
    clientMessageId: 'failed',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
    turnOptions: { model: MODEL }
  })
  await expect(turn).rejects.toThrow(error.message)
  expect(host.appliedTurnOptions?.effort).toBe(expected)
})
