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
  const line = (endReason: string, accountAtLastLaunch = 'same', followUp = 'planned') =>
    describeWorkerContinuation({
      history: 'saved',
      endReason,
      accountAtLastLaunch,
      followUp,
      ...(followUp === 'planned' ? { argv } : {})
    })
  expect(line('idle')).toMatch(
    /^history saved \(chat ended: idle\); to try giving it more work \(the send still checks your Run access and its workspace\): .*orchestration send --to dispatch:ctx_neon/
  )
  expect(line('account-switch', 'changed')).toMatch(
    /^history saved \(chat ended: account switch; account changed at its last launch\); to try giving it more work \(the send still checks your Run access and its workspace\): /
  )
  // Same and unknown never print alike.
  expect(line('idle', 'same')).toContain('(chat ended: idle);')
  expect(line('idle', 'unknown')).toContain(
    '(chat ended: idle; account at its last launch not known);'
  )
  // Saved history alone is no promise; a refused plan and an unreadable one say different things.
  expect(line('idle', 'same', 'refused')).toBe(
    'history saved (chat ended: idle); Orca starts no follow-up for this Dispatch'
  )
  expect(line('idle', 'same', 'unknown')).toBe(
    "history saved (chat ended: idle); Orca couldn't read whether it starts a follow-up"
  )
  expect(line('outgrown')).toContain('(chat ended: replaced)')
  expect(line('restart')).toContain('(chat ended: Orca restarted)')
  expect(line('newer-build-reason')).toContain('(chat ended: reason unknown)')
  expect(line('idle')).not.toContain('provider')
  expect(describeWorkerContinuation(undefined)).toBeUndefined()
})
