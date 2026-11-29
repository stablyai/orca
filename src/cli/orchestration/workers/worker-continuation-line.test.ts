import { expect, it } from 'vitest'
import { describeWorkerContinuation } from './worker-agent-views'

const argv = [
  'orchestration',
  'send',
  '--to',
  'dispatch:ctx_neon',
  '--subject',
  '...',
  '--body',
  '...'
]

it("says the chat ended, in words, so Orca's own stop never reads as a provider failure", () => {
  const line = (endReason: string, accountAtLastLaunch = 'same', followUp = true) =>
    describeWorkerContinuation({
      history: 'saved',
      endReason,
      accountAtLastLaunch,
      followUp: followUp ? { argv } : null
    })
  expect(line('idle')).toMatch(
    /^history saved \(chat ended: idle\); to give it more work: .*orchestration send --to dispatch:ctx_neon/
  )
  expect(line('account-switch', 'changed')).toMatch(
    /^history saved \(chat ended: account switch; account changed at its last launch\); to give it more work: /
  )
  expect(line('idle', 'unknown')).toContain('(chat ended: idle)')
  // Saved history alone is no promise Orca takes more work for this Dispatch.
  expect(line('idle', 'same', false)).toBe(
    'history saved (chat ended: idle); Orca starts no follow-up for this Dispatch'
  )
  expect(line('outgrown')).toContain('(chat ended: replaced)')
  expect(line('restart')).toContain('(chat ended: Orca restarted)')
  expect(line('newer-build-reason')).toContain('(chat ended: reason unknown)')
  expect(line('idle')).not.toContain('provider')
  expect(describeWorkerContinuation(undefined)).toBeUndefined()
})
