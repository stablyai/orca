import { describe, expect, it } from 'vitest'
import { botToolProblemsRead } from './bot-tool-operations'

describe('bots.tools.problems reason codec', () => {
  it('keeps a known reason and reads a newer host reason as none, keeping the host text', () => {
    const problems = botToolProblemsRead.interpret({
      id: 'rpc-1',
      ok: true,
      result: {
        problems: {
          lost: { kind: 'failed', reason: 'lost-login', detail: 'English' },
          newer: { kind: 'failed', reason: 'from-a-newer-host', detail: 'Server said no' }
        }
      }
    }).problems
    expect(problems.lost).toEqual({ kind: 'failed', reason: 'lost-login', detail: 'English' })
    expect(problems.newer.reason).toBeUndefined()
    expect(problems.newer).toEqual({ kind: 'failed', detail: 'Server said no' })
  })
})
