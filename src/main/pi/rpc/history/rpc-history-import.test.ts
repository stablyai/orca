import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPiHistoryImportPlan, type PiSessionEntry } from './rpc-history-import'

afterEach(() => {
  vi.restoreAllMocks()
})

function piEntries(count: number): PiSessionEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `e${index}`,
    parentId: index === 0 ? null : `e${index - 1}`,
    type: 'message',
    timestamp: '2026-12-01T00:00:00.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text: `entry ${index}` }] }
  }))
}

describe('Pi history import plan', () => {
  it('yields once its turn budget is spent and stops when cancelled during the turn', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    let cancelled = false
    const yieldTurn = vi.fn(async () => {
      cancelled = true
    })
    const plan = () =>
      createPiHistoryImportPlan({
        sessionFile: '/sessions/pi.jsonl',
        epoch: 'epoch-1',
        reads: { savedItemIds: async () => [] },
        path: piEntries(4),
        rewound: false,
        divider: false,
        check: () => {
          if (cancelled) {
            throw new Error('catch-up-cancelled')
          }
        },
        yieldTurn
      })

    expect(await plan()).not.toBeNull()
    expect(yieldTurn).not.toHaveBeenCalled()

    let now = 0
    clock.mockImplementation(() => (now += 5))
    await expect(plan()).rejects.toThrow('catch-up-cancelled')
    expect(yieldTurn).toHaveBeenCalledTimes(1)
  })
})
