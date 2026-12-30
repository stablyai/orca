import { expect, it } from 'vitest'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { OrchestrationMailboxPointerState } from '../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { GraphLeafTerminals } from './graph-leaf-terminals'

it('holds mail for a terminal without a pane only while it may still run', () => {
  const mail = new OrchestrationMailboxPointerState()
  const verdicts = new Map<string, PtyLivenessVerdict>([
    ['ended', { status: 'exited' }],
    ['running', { status: 'live', ptyIds: ['running'] }],
    ['unreachable', { status: 'unverifiable', reason: 'host lost' }]
  ])
  const deps = {
    records: {},
    ptyHost: { getPtyLivenessVerdict: (ptyId: string) => verdicts.get(ptyId) ?? null },
    mail: { orchestrationMailboxPointerDelivery: mail }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a departing pane's mark reads only these members.
  const terminals = new GraphLeafTerminals(deps as never)
  const isHeld = (ptyId: string): boolean => {
    mail.beginFlight(ptyId)
    return mail.deferFlightIfColdParked(ptyId)
  }

  // Marked while its pane was parked, then it ended, then the pane went away.
  terminals.markColdParked('ended')
  for (const ptyId of ['ended', 'running', 'unreachable', 'unknown']) {
    terminals.departedLeafHost().markPtyColdParked(ptyId)
  }

  expect(isHeld('ended')).toBe(false)
  expect(isHeld('running')).toBe(true)
  expect(isHeld('unreachable')).toBe(true)
  expect(isHeld('unknown')).toBe(true)
})
