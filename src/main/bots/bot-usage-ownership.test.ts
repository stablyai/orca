import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/attempt-outcome-projection'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { reviseAgentSessionProviderResumePoint } from '../runtime/agent-session/ownership/agent-session-provider-handle-transition'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { nativeUsageAliases, botUsageOwnership, usageOriginProven } from './bot-usage-ownership'
import {
  readBotUsageOwnershipRows,
  USAGE_ASSIGNEE_DISPATCHES_SQL
} from './bot-usage-ownership-rows'

const readBotUsageOwnership = (
  db: OrchestrationDb,
  sessionIds: string[],
  dispatchIds: string[],
  rootOf: (id: string) => string
) =>
  botUsageOwnership(readBotUsageOwnershipRows(db, { sessionIds, dispatchIds }), dispatchIds, rootOf)

it('excludes shared worker lineages and their children using indexed historical dispatch ownership', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-bot-usage-owners-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  try {
    const worker = testOrcaSessionId('shared-worker')
    const successor = testOrcaSessionId('worker-successor')
    const child = testOrcaSessionId('child-worker')
    const safe = testOrcaSessionId('safe-worker')
    const botA = testOrcaSessionId('bot-a-home')
    const botB = testOrcaSessionId('bot-b-home')
    const dispatch = (creator: typeof worker, assignee: typeof worker) => {
      const result = db.dispatches.createDispatchContext({
        taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'isolated usage ownership' })
          .id,
        assigneeHandle: formatOrcaSessionAddress(assignee),
        creator: { kind: 'session', orcaSessionId: creator },
        maxDepth: 100
      })
      db.dispatchCompletion.failDispatch(result.id, 'stopped')
      return result.id
    }
    const a = dispatch(botA, worker)
    const nested = dispatch(worker, child)
    db.db
      .prepare(
        'UPDATE dispatch_contexts SET creator_orca_session_id = NULL, creator_pane_key = ? WHERE id = ?'
      )
      .run(chatPaneKey(worker), nested)
    dispatch(botB, successor)
    const exclusive = dispatch(botA, safe)
    const rootOf = (id: string) => (id === successor ? worker : id)
    const ownership = readBotUsageOwnership(
      db,
      [worker, successor, child, safe],
      [a, nested, exclusive],
      rootOf
    )
    expect([...ownership.excluded].sort()).toEqual([worker, child].sort())
    expect(ownership.startedAt.has(safe)).toBe(true)
    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${USAGE_ASSIGNEE_DISPATCHES_SQL}`)
      .all(JSON.stringify([worker]))
    expect(JSON.stringify(plan)).toContain(
      'SEARCH dispatch_contexts USING INDEX idx_dispatch_assignee_orca_session_id'
    )
    expect([...readBotUsageOwnership(db, [safe], [exclusive], rootOf).excluded]).toEqual([])
    const reused = testOrcaSessionId('reused-within-bot')
    const reusedChild = testOrcaSessionId('reused-child')
    const firstChat = dispatch(botA, reused)
    const secondChat = dispatch(botB, reused)
    const beneathReused = dispatch(reused, reusedChild)
    expect(
      [
        ...readBotUsageOwnership(
          db,
          [reused, reusedChild],
          [firstChat, secondChat, beneathReused],
          rootOf
        ).excluded
      ].sort()
    ).toEqual([reused, reusedChild].sort())
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('keeps native provider identities apart from SSH/WSL replicas and refuses preexisting adopted history', () => {
  const record = agentSessionConversationView(agentSessionRecordFixture())
  expect(nativeUsageAliases(record)).toEqual(['["claude","provider-session-alpha-1"]'])
  expect(
    nativeUsageAliases({
      ...record,
      location: { ...record.location, executionHostId: 'ssh:remote' }
    })
  ).toEqual([])
  expect(
    nativeUsageAliases({ ...record, location: { ...record.location, wslDistro: 'Ubuntu' } })
  ).toEqual([])
  expect(usageOriginProven(record, 'claude', 'provider-session-alpha-1')).toBe(true)
  const adopted = {
    ...record,
    providerHandleChain: [{ ...record.providerHandleChain[0], origin: 'adopted' as const }]
  }
  expect(usageOriginProven(adopted, 'claude', 'provider-session-alpha-1')).toBe(false)
  const original = agentSessionRecordFixture()
  const resumed = reviseAgentSessionProviderResumePoint({
    record: original,
    fence: original.lease.runtimeFence,
    handle: claudeProviderHandle('provider-session-alpha-1', 'later-cursor'),
    now: 3000
  })
  expect(resumed.providerHandleChain[0].observedAt).toBe(3000)
  expect(
    usageOriginProven(
      agentSessionConversationView(resumed),
      'claude',
      'provider-session-alpha-1',
      2000
    )
  ).toBe(false)
})
