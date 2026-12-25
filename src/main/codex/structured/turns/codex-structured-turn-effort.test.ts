// Codex sends an effort its model lacks as is, and the API refuses the turn with HTTP 400 (#82734).
import { expect, it } from 'vitest'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  compileCodexMessageOptions,
  structuredMessageSteeringOptionsDiffer
} from '../../../../shared/agent-session/options/codex-message-compiler'
import { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import { installCodexRequestedSettings } from '../catalog/codex-structured-requested-settings'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { startCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

const MODEL = 'gpt-6.3-astra'
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

async function codexHost(row: Record<string, unknown> | null, saved: Record<string, string>) {
  const store = new AgentModelCatalogStore()
  const { models } = await listCodexModelPages(async () => ({
    data: row ? [{ model: MODEL, ...row }] : [],
    nextCursor: null
  }))
  store.recordSuccess('account', 'codex', { models, origin: 'probe', complete: true }, 'discovery')
  const sent: { method: string; params?: Record<string, unknown> }[] = []
  const request = async (method: string, params?: Record<string, unknown>) => {
    sent.push({ method, params })
    return { turn: { id: 'turn' } }
  }
  const host = {
    threadId: 'thread',
    options: new Map(Object.entries(saved)),
    reportedOptions: { model: MODEL, effort: 'minimal' },
    appliedTurnOptions: { model: MODEL, effort: 'minimal' },
    appliedTurnInputOptions: { ...saved },
    catalogAccess: { store, fingerprint: 'account', accountHomePath: '/codex' },
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: { request }
  } satisfies CodexTurnHost
  return { host, sent }
}

function row(levels: string[], defaultReasoningEffort?: string) {
  return {
    supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort
  }
}

it.each([
  ['an unsupported effort runs as the model default', row(LEVELS, 'medium'), 'minimal', 'medium'],
  ['a supported effort is kept', row(LEVELS, 'medium'), 'high', 'high'],
  ['unknown levels keep the pick', { defaultReasoningEffort: 'medium' }, 'minimal', 'minimal'],
  ['an unlisted model keeps the pick', null, 'minimal', 'minimal'],
  ['an empty level list sends none', row([]), 'minimal', undefined],
  ['no known default sends none', row(LEVELS), 'minimal', undefined]
])('%s', async (_name, listed, effort, runs) => {
  const saved = { model: MODEL, effort }
  const { host, sent } = await codexHost(listed, saved)

  await startCodexTurn(host, {
    clientMessageId: 'first',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
    executionOptions: saved,
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(host), saved)
  })

  expect(sent.map(({ method }) => method)).toEqual(['turn/start'])
  expect(sent[0].params?.effort).toBe(runs)
  expect(sent[0].params?.collaborationMode).toMatchObject({
    settings: { model: MODEL, reasoning_effort: runs ?? null }
  })
  expect(host.appliedTurnOptions.effort).toBe(runs)
  // The saved pick stays, so the same pick on a later message is no settings change.
  expect(Object.fromEntries(host.options)).toEqual(saved)
  const steering = { kind: 'codex', compiler: captureCodexMessageCompilerInputs(host) } as const
  expect(structuredMessageSteeringOptionsDiffer(steering, saved)).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(steering, undefined)).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(steering, { ...saved, effort: 'low' })).toBe(true)
})

it('installs the model default for work that starts without a turn, and remembers the pick', async () => {
  const saved = { model: MODEL, effort: 'minimal' }
  const { host, sent } = await codexHost(row(LEVELS, 'medium'), saved)
  const session = { ...host, fence: 1, appliedSettings: new CodexAppliedSettings() }

  const installed = await installCodexRequestedSettings(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the install reads only these session fields.
    session as unknown as Parameters<typeof installCodexRequestedSettings>[0],
    { fence: 1, executionOptions: saved },
    1000,
    () => true,
    false
  )

  expect(installed).toEqual({ ok: true })
  expect(sent).toEqual([
    {
      method: 'thread/settings/update',
      params: { threadId: 'thread', model: MODEL, effort: 'medium' }
    }
  ])
  expect(session.appliedTurnOptions.effort).toBe('medium')
  expect(session.appliedTurnInputOptions.effort).toBe('minimal')
})
