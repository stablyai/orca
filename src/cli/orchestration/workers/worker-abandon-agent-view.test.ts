import { describe, expect, it } from 'vitest'
import { formatAgentFieldsText } from '../agent-view'
import { WORKER_ABANDON_VIEW, type WorkerAbandonReceipt } from './worker-release-agent-view'

const RECEIPT: WorkerAbandonReceipt = {
  dispatchId: 'ctx_1',
  state: 'abandoned',
  alreadySettled: false,
  stale: false,
  processAction: 'none',
  warning: 'Possibly-live resources were retained; no process was stopped or deleted.',
  residualResources: [
    { kind: 'terminal', role: 'setup', action: 'created', id: 'term_setup' },
    { kind: 'worktree', action: 'created', id: 'wt_1' }
  ]
}

function text(receipt: WorkerAbandonReceipt): string {
  const view = WORKER_ABANDON_VIEW
  return view.text!(view.fields(receipt), receipt)
}

describe('worker-abandon text', () => {
  it('names what the start made and the abandon kept, not a bare created-terminal row', () => {
    const printed = text(RECEIPT)

    expect(printed).not.toContain('action=created')
    expect(printed).toContain('retainedResources=terminal:term_setup(setup),worktree:wt_1')
    expect(printed.split('\n')).toHaveLength(1)
  })

  it('prints no resource field when nothing was retained', () => {
    expect(text({ ...RECEIPT, residualResources: [] })).not.toContain('retainedResources')
  })

  it('keeps --json fields as the runtime sent them', () => {
    expect(WORKER_ABANDON_VIEW.fields(RECEIPT)).toEqual(RECEIPT)
    // The default text would have printed each effect as its own row.
    expect(formatAgentFieldsText(RECEIPT)).toContain('kind=terminal role=setup action=created')
  })
})
