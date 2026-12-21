import { describe, expect, it } from 'vitest'
import { AcpOutputLoopGuard } from './acp-output-loop-guard'

describe('AcpOutputLoopGuard', () => {
  it('trips only after a quiet marker and five repeated request closes', () => {
    const guard = new AcpOutputLoopGuard()
    expect(guard.observe('turn-1', 'assistant', 'NO_REPLY')).toBe(false)
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(4))).toBe(false)
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n')).toBe(true)
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(20))).toBe(false)
  })

  it('does not trip normal turns or reasoning output', () => {
    const guard = new AcpOutputLoopGuard()
    expect(guard.observe('turn-1', 'assistant', '</USER_REQUEST>\n'.repeat(10))).toBe(false)
    expect(guard.observe('turn-2', 'reasoning', `NO_REPLY${'</USER_REQUEST>\n'.repeat(10)}`)).toBe(false)
  })
})
