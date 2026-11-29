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
  const line = (endReason: string, accountChangedAtLastLaunch = false) =>
    describeWorkerContinuation({ native: 'resumable', endReason, accountChangedAtLastLaunch, argv })
  expect(line('idle')).toMatch(
    /^resumable \(chat ended: idle\); to give it more work: .*orchestration send --to dispatch:ctx_neon/
  )
  expect(line('account-switch', true)).toMatch(
    /^resumable \(chat ended: account switch; account changed at its last launch\); to give it more work: /
  )
  expect(line('outgrown')).toContain('(chat ended: replaced)')
  expect(line('restart')).toContain('(chat ended: Orca restarted)')
  expect(line('newer-build-reason')).toContain('(chat ended: reason unknown)')
  expect(line('idle')).not.toContain('provider')
  expect(describeWorkerContinuation(undefined)).toBeUndefined()
})
