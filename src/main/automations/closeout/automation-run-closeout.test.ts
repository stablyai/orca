import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { AutomationRunCloseout } from '../../../shared/automations/history/automation-run-closeout'
import { updateAutomationRun } from '../../persistence/scheduling-automations/automation-run-operations'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  automationCloseoutHold,
  captureAutomationRunCloseout,
  registerAutomationCompletionReceipt,
  type AutomationReceiptStore
} from './automation-run-closeout'
import { parseAutomationCompletionReceipt } from './automation-completion-receipt'
import {
  binding,
  ownedRun,
  policy,
  receiptFixture,
  runFixture
} from './automation-closeout.test-fixture'

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-receipt-'))
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function rig() {
  const path = join(directory, 'run.json')
  const state = getDefaultPersistedState(directory)
  state.automationRuns = [ownedRun()]
  let current = structuredClone(binding)
  const lanes = new Map<string, Promise<void>>()
  const operations = {
    state,
    flush: () => writeFileSync(path, JSON.stringify(state.automationRuns)),
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  operations.flush()
  const readCommitted = (): AutomationRun[] => JSON.parse(readFileSync(path, 'utf8'))
  const store: AutomationReceiptStore = {
    inAutomationLane: (id, operation) => runKeyedSerializedOperation(lanes, id, operation),
    readRun: () => state.automationRuns[0],
    currentBinding: () => current,
    readArtifact: async () => new TextEncoder().encode('artifact'),
    writeCloseout: async (run, closeout) => {
      updateAutomationRun(operations, {
        runId: run.id,
        status: run.status,
        error: run.error,
        closeout
      })
    },
    readCommittedCloseout: async () => readCommitted()[0].closeout ?? null
  }
  const update = (change: Partial<AutomationRun>) => {
    state.automationRuns[0] = { ...state.automationRuns[0], ...change }
    operations.flush()
  }
  return {
    store,
    update,
    readCommitted,
    state,
    replace: () => {
      current = { ...current, runtimeFence: 4 }
    }
  }
}

describe('native automation receipt custody', () => {
  it('recommits an identical retry after memory advanced but durable flush failed', async () => {
    const r = rig()
    await expect(
      registerAutomationCompletionReceipt(
        {
          ...r.store,
          writeCloseout: async (_run, closeout) => {
            r.state.automationRuns[0] = { ...r.state.automationRuns[0], closeout }
            throw new Error('flush failed')
          }
        },
        receiptFixture()
      )
    ).rejects.toThrow('flush failed')
    expect(r.readCommitted()[0].closeout?.receipt).toBeUndefined()
    const receipt = await registerAutomationCompletionReceipt(r.store, receiptFixture())
    expect(r.readCommitted()[0].closeout?.receipt).toEqual(receipt)
  })

  it('commits before acknowledging, survives restart and rejects a changed retry', async () => {
    const r = rig()
    const committed = await registerAutomationCompletionReceipt(r.store, receiptFixture())
    expect(r.readCommitted()[0].closeout?.receipt).toEqual(committed)
    expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe(
      'awaiting-final-turn'
    )
    r.state.automationRuns = r.readCommitted()
    expect(await registerAutomationCompletionReceipt(r.store, receiptFixture())).toEqual(committed)
    await expect(
      registerAutomationCompletionReceipt(r.store, { ...receiptFixture(), summary: 'Changed' })
    ).rejects.toThrow('already has a different receipt')
    expect(r.readCommitted()[0].closeout?.receipt).toEqual(committed)
  })

  it('holds a successful no-output run after receipt, final turn and Home storage in either order', async () => {
    for (const receiptFirst of [true, false]) {
      const r = rig()
      const finish = () =>
        r.update({
          status: 'completed',
          outputSnapshot: null,
          closeout: {
            ...r.state.automationRuns[0].closeout!,
            finalTurn: {
              promptMessageId: binding.promptMessageId,
              turnItemId: 'turn-1',
              journalCursor: 'cursor-1',
              outcome: 'success'
            }
          }
        })
      if (!receiptFirst) {
        finish()
      }
      const receipt = await registerAutomationCompletionReceipt(r.store, receiptFixture())
      if (receiptFirst) {
        finish()
      }
      expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe(
        'awaiting-home-return'
      )
      r.update({
        closeout: {
          ...r.state.automationRuns[0].closeout!,
          homeReturn: {
            homeSessionId: 'existing-home',
            itemId: 'home-note-1',
            journalCursor: 'home-cursor-1',
            receiptSha256: receipt.sha256
          }
        }
      })
      r.state.automationRuns = r.readCommitted()
      expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe(
        'input-custody-unavailable'
      )
      expect(automationCloseoutHold(r.state.automationRuns[0], { enabled: false }, binding)).toBe(
        'policy-disabled'
      )
      expect(r.readCommitted()[0].closeout?.receipt).toEqual(receipt)
    }
  })

  it('retains absent/failed/mismatched evidence and completed runs whose return failed', async () => {
    const r = rig()
    expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe(
      'awaiting-receipt'
    )
    const receipt = await registerAutomationCompletionReceipt(r.store, receiptFixture())
    const closeout: AutomationRunCloseout = {
      ...r.state.automationRuns[0].closeout!,
      finalTurn: {
        promptMessageId: binding.promptMessageId,
        turnItemId: 'turn-1',
        journalCursor: 'cursor-1',
        outcome: 'success'
      }
    }
    r.update({ status: 'completed', error: 'Home write failed', closeout })
    expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe('return-failed')
    r.update({ status: 'dispatch_failed', error: null })
    expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe('failed-run')
    r.update({
      status: 'completed',
      closeout: {
        ...closeout,
        receipt: {
          ...receipt,
          binding: { ...binding, promptMessageId: 'another-turn' }
        }
      }
    })
    expect(automationCloseoutHold(r.state.automationRuns[0], policy, binding)).toBe(
      'identity-changed'
    )
    const failed = rig()
    await registerAutomationCompletionReceipt(failed.store, {
      ...receiptFixture(),
      outcome: 'failed'
    })
    expect(automationCloseoutHold(failed.state.automationRuns[0], policy, binding)).toBe(
      'failed-receipt'
    )
  })

  it('rejects unbound callers, stale native fences, unreadable commits and altered artifact bytes', async () => {
    const r = rig()
    await expect(
      registerAutomationCompletionReceipt(
        { ...r.store, currentBinding: () => null },
        receiptFixture()
      )
    ).rejects.toThrow('no native run binding')
    r.replace()
    await expect(registerAutomationCompletionReceipt(r.store, receiptFixture())).rejects.toThrow(
      'no longer belongs'
    )
    const unread = rig()
    await expect(
      registerAutomationCompletionReceipt(
        { ...unread.store, readCommittedCloseout: async () => null },
        receiptFixture()
      )
    ).rejects.toThrow('storage acknowledgement did not match')
    expect(unread.readCommitted()[0].closeout?.receipt?.body.receiptId).toBe('business-receipt-1')
    const artifact = {
      ...receiptFixture(),
      artifacts: [{ uri: 'fixture:artifact', size: 8, sha256: '0'.repeat(64) }]
    }
    await expect(registerAutomationCompletionReceipt(rig().store, artifact)).rejects.toThrow(
      'stored bytes'
    )
    const raced = rig()
    await expect(
      registerAutomationCompletionReceipt(
        {
          ...raced.store,
          readArtifact: async () => {
            raced.replace()
            return new TextEncoder().encode('artifact')
          }
        },
        {
          ...artifact,
          artifacts: [
            {
              ...artifact.artifacts[0],
              sha256: 'c7c5c1d70c5dec4416ab6158afd0b223ef40c29b1dc1f97ed9428b94d4cadb1c'
            }
          ]
        }
      )
    ).rejects.toThrow('no longer belongs')
  })

  it('rejects self-attested native identity and incomplete delivery evidence at ingress', () => {
    expect(() =>
      parseAutomationCompletionReceipt({ ...receiptFixture(), runId: 'another-run' })
    ).toThrow('unrecognized_keys')
    expect(() =>
      parseAutomationCompletionReceipt({ ...receiptFixture(), kind: 'delivered' })
    ).toThrow('delivered message ID')
    expect(() => parseAutomationCompletionReceipt({ ...receiptFixture(), evidence: [] })).toThrow(
      'Too small: expected array to have >=1 items'
    )
  })

  it('refuses excluded launch origins, protected sessions and historical records', () => {
    const run = runFixture()
    const fresh = { origin: 'fresh-local-chat', binding, protectedSession: false } as const
    expect(captureAutomationRunCloseout(run, { enabled: false }, fresh)).toBeNull()
    for (const origin of ['existing', 'terminal', 'remote'] as const) {
      expect(captureAutomationRunCloseout(run, policy, { ...fresh, origin })).toBeNull()
    }
    expect(
      captureAutomationRunCloseout(run, policy, { ...fresh, protectedSession: true })
    ).toBeNull()
    expect(
      captureAutomationRunCloseout(run, policy, {
        ...fresh,
        binding: { ...binding, sessionId: 'existing-home' }
      })
    ).toBeNull()
    for (let id = 0; id < 24; id++) {
      expect(
        captureAutomationRunCloseout(
          { ...run, id: `historical-${id}`, createdAt: 99 },
          policy,
          fresh
        )
      ).toBeNull()
    }
    expect(captureAutomationRunCloseout({ ...run, status: 'completed' }, policy, fresh)).toBeNull()
  })
})
