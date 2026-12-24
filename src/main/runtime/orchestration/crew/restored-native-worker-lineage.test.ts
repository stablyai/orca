// @orca-isolated-worker -- Reopens the journal writer while restoring durable chat records.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  publicLineageFixture,
  LINEAGE_PARENT,
  LINEAGE_CHILD,
  canonicalChatRow
} from '../../workspaces/process-listing/runtime-agent-lineage.test-fixture'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  openTestAgentSessionRecordStore,
  closeTestAgentSessionDatabase
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { conversationRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'

const WORKSPACE = 'folder:lineage'
const record = (sessionId: string) =>
  agentSessionRecordFixture({ sessionId, location: { workspaceId: WORKSPACE } })
const tab = (sessionId: string) => ({ tabId: structuredAgentSessionTabId(sessionId), sessionId })

it('restores completed visible chat lineage without stale attention or changing live work', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-restored-worker-'))
  await seedTestAgentSessionRecordStore(directory, {
    records: [record(LINEAGE_PARENT), record(LINEAGE_CHILD)],
    sessionTabs: [tab(LINEAGE_PARENT), tab(LINEAGE_CHILD)]
  })
  let store = await openTestAgentSessionRecordStore(directory)
  const fixture = publicLineageFixture(WORKSPACE, {
    dbPath: join(directory, 'orchestration.sqlite'),
    getSessionRecords: () => conversationRecordReader(store)
  })
  try {
    fixture.db.completeDispatch(fixture.dispatch.id)
    fixture.db.db
      .prepare('UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', fixture.dispatch.id)
    await closeTestAgentSessionDatabase(directory)
    fixture.reopen()
    store = await openTestAgentSessionRecordStore(directory)

    const pane = canonicalChatRow(LINEAGE_CHILD)
    const context = fixture.projection.buildByPaneKey()?.[pane]
    expect(context).toMatchObject({
      dispatchId: fixture.dispatch.id,
      dispatchStatus: 'completed',
      restoredParentPaneKey: canonicalChatRow(LINEAGE_PARENT)
    })
    expect(context?.parentPaneKey).toBeUndefined()
    expect(context?.parentTerminalHandle).toBeUndefined()
    expect(context?.coordinatorHandle).toBeUndefined()
    expect(fixture.projection.buildByPaneKey()?.[pane]).toBe(context)
    expect(context?.attention).toBeUndefined()
    expect(fixture.projection.getForPaneKey(pane)).toEqual(context)
    expect(fixture.build().agents.find((row) => row.paneKey === pane)).toMatchObject({
      parentPaneKey: canonicalChatRow(LINEAGE_PARENT),
      restoredParent: true,
      state: 'working',
      prompt: 'Implement work'
    })

    await store.setSessionTabVisibility(LINEAGE_CHILD, false)
    expect(fixture.projection.buildByPaneKey()?.[pane]).toBeUndefined()
    expect(fixture.projection.getForPaneKey(pane)).toBeUndefined()
    await store.setSessionTabVisibility(LINEAGE_CHILD, true)
    const next = fixture.db.createDispatchContext({
      taskId: fixture.db.createTask({ runId: fixture.run.id, spec: 'The current assignment' }).id,
      assigneeHandle: fixture.privateHandle,
      assigneePaneKey: fixture.privatePane,
      processIncarnation: fixture.dispatch.process_incarnation!,
      creator: { kind: 'system' },
      maxDepth: 99
    })
    expect(fixture.projection.buildByPaneKey()?.[pane]?.dispatchId).toBe(next.id)
    expect(fixture.projection.getForPaneKey(pane)?.dispatchId).toBe(next.id)
  } finally {
    fixture.db.close()
    await closeTestAgentSessionDatabase(directory)
    rmSync(directory, { recursive: true, force: true })
  }
})

it('resolves an old completed worker through the durable clear successor after reopening', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-restored-clear-'))
  const next = testOrcaSessionId('89e58a0a-d1cc-43bd-bd09-56b7d78c1c50')
  await seedTestAgentSessionRecordStore(directory, {
    records: [
      record(LINEAGE_PARENT),
      {
        ...record(LINEAGE_CHILD),
        conversationCommand: {
          command: 'clear',
          state: 'completed',
          replacementSessionId: next,
          operationId: 'saved-clear',
          callerKey: 'saved-caller',
          phase: 'committed'
        }
      },
      record(next)
    ],
    sessionTabs: [tab(LINEAGE_PARENT), tab(next)]
  })
  const store = await openTestAgentSessionRecordStore(directory)
  const fixture = publicLineageFixture(WORKSPACE, {
    dbPath: join(directory, 'orchestration.sqlite'),
    getSessionRecords: () => conversationRecordReader(store)
  })
  try {
    fixture.db.completeDispatch(fixture.dispatch.id)
    fixture.db.db
      .prepare('UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', fixture.dispatch.id)
    fixture.reopen()
    const contexts = fixture.projection.buildByPaneKey()
    expect(contexts?.[canonicalChatRow(next)]?.restoredParentPaneKey).toBe(
      canonicalChatRow(LINEAGE_PARENT)
    )
    expect(contexts?.[canonicalChatRow(LINEAGE_CHILD)]).toBeUndefined()
    expect(fixture.projection.getForPaneKey(canonicalChatRow(next))).toEqual(
      contexts?.[canonicalChatRow(next)]
    )
  } finally {
    fixture.db.close()
    await closeTestAgentSessionDatabase(directory)
    rmSync(directory, { recursive: true, force: true })
  }
})
