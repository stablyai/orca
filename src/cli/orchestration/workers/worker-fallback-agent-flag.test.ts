import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_FALLBACK_AGENTS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_FALLBACK_MODELS_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

async function sentParams(
  flag: string | undefined,
  capabilities: string[]
): Promise<Record<string, unknown> | undefined> {
  let sent: Record<string, unknown> | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI worker-start handler calls only client.call.
  const client = {
    call: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'orchestration.workerStart') {
        sent = params
      }
      return method === 'status.get'
        ? { result: { capabilities }, meta: { runtimeId: 'rt_cli' } }
        : {
            result: { dispatchId: 'ctx_new', taskId: 'task_1', state: 'ready' },
            meta: { runtimeId: 'rt_cli' }
          }
    }
  } as unknown as RuntimeClient
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const fallbackFlag: [string, string][] = flag === undefined ? [] : [['fallback-agent', flag]]
  await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
    flags: new Map<string, string | boolean>([
      ['task', 'task_1'],
      ['agent', 'claude'],
      ['from', 'term_coord'],
      ...fallbackFlag
    ]),
    client,
    cwd: '/tmp',
    json: true
  })
  return sent
}

describe('worker-start --fallback-agent on the wire', () => {
  afterEach(() => vi.restoreAllMocks())

  it('sends none as an empty list, distinct from no flag, which leaves the host its shared list', async () => {
    const current = [
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_WORKER_FALLBACK_AGENTS_RUNTIME_CAPABILITY
    ]
    expect(await sentParams(undefined, current)).not.toHaveProperty('fallbackAgents')
    expect((await sentParams('none', current))?.fallbackAgents).toEqual([])
    expect((await sentParams('codex,gemini', current))?.fallbackAgents).toEqual(['codex', 'gemini'])
    // An older host has no shared list, so none sends nothing it would reject.
    expect(
      await sentParams('none', [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY])
    ).not.toHaveProperty('fallbackAgents')
  })

  it('sends models beside the agent names only to a host that takes them', async () => {
    const agentsOnly = [
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_WORKER_FALLBACK_AGENTS_RUNTIME_CAPABILITY
    ]
    const withModels = [...agentsOnly, ORCHESTRATION_WORKER_FALLBACK_MODELS_RUNTIME_CAPABILITY]
    expect(await sentParams('claude:opus@high,claude:sonnet,codex', withModels)).toMatchObject({
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [
        { agent: 'claude', model: 'opus', effort: 'high' },
        { agent: 'claude', model: 'sonnet' },
        { agent: 'codex' }
      ]
    })
    expect(await sentParams('codex,gemini', agentsOnly)).not.toHaveProperty('fallbackEntries')
    await expect(sentParams('claude:opus', agentsOnly)).rejects.toThrow(
      'does not support a model on a worker fallback agent'
    )
    await expect(sentParams('gemini:gemini-2.5-pro@high', withModels)).rejects.toThrow(
      'does not offer effort'
    )
  })
})
