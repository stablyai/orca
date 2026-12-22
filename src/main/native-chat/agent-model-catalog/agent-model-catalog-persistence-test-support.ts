import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { resolveHiddenProbeCwd } from '../../lib/hidden-probe-cwd'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import {
  agentModelCatalogFingerprint,
  agentModelCatalogScopeFingerprint
} from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

export const HOME = { variable: 'CODEX_HOME', path: '/account' }

export const models = (
  ids: readonly string[],
  withEfforts = false
): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({
    id,
    label: id,
    isDefault: index === 0,
    efforts: withEfforts
      ? [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ]
      : []
  }))

export function createTempStateDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'orca-catalog-ttl-')).then((dir) => {
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    return dir
  })
}

// Registered after its directory, so it closes first: Windows cannot remove an open database.
export function openTestPersistence(dir: string) {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  onTestFinished(() => persistence.close())
  return persistence
}

export function createHarness(options: {
  agent: 'claude' | 'codex' | 'antigravity'
  now: () => number
  persistenceTtlMs?: number
  inputStamp?: () => string | undefined
  complete?: () => boolean | undefined
  listedModels?: readonly string[]
  withEfforts?: boolean
  configured?: AgentModelCatalogSuccess['configured']
  unavailable?: () => AgentModelCatalogSuccess['unavailable']
  gate?: () => Promise<void>
}) {
  const { agent, now, persistenceTtlMs } = options
  const store = new AgentModelCatalogStore({ now, persistenceTtlMs })
  const listed = [...(options.listedModels ?? ['model-a', 'model-b'])]
  const independent = agent === 'claude' || agent === 'codex'
  const runs: string[] = []
  const buildSuccess = (): AgentModelCatalogSuccess => {
    const unavailable = options.unavailable?.()
    const complete = options.complete ? options.complete() : independent ? true : undefined
    return {
      origin: 'probe',
      models: models(listed, options.withEfforts),
      ...(complete !== undefined ? { complete } : {}),
      ...(options.configured ? { configured: options.configured } : {}),
      ...(unavailable ? { unavailable } : {})
    }
  }
  const resolve = vi.fn<NonNullable<AgentModelCatalogProbe['resolve']>>(async (_home, cwd) => ({
    identity: { command: agent, cwd },
    ...(options.inputStamp ? { inputStamp: options.inputStamp() } : {}),
    run: async () => {
      runs.push(cwd)
      await options.gate?.()
      return buildSuccess()
    }
  }))
  const probe: AgentModelCatalogProbe = Object.assign(async () => buildSuccess(), { resolve })
  const record = agentSessionRecordFixture({
    sessionId: 'chat-1',
    provider: agent,
    accountHome: HOME,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'folder'
    }
  })
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => agentSessionConversationView(record),
    getRecord: (id): AgentSessionRecord | undefined => (id === 'chat-1' ? record : undefined),
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    workspaceMayOverrideDefaultModel: async () => false,
    hasChatRecords: (candidate) => candidate === agent,
    probes: { [agent]: probe }
  })
  onTestFinished(() => service.stop())
  const base = agentModelCatalogFingerprint({ agent, accountHome: HOME, wslDistro: null })
  const listIn = resolveHiddenProbeCwd()
  const fingerprint = independent
    ? agentModelCatalogScopeFingerprint(base, listIn, { command: agent, cwd: listIn })
    : base
  return { store, service, runs, resolve, base, fingerprint, listed }
}
