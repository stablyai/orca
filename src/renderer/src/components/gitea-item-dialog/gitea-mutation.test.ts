import { describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { createReadOrder, newestReadOnly } from './gitea-mutation'

describe('newestReadOnly', () => {
  it('lets an older read apply when the newer read failed', () => {
    const order = { current: createReadOrder() }
    const apply = vi.fn()
    const initial = newestReadOnly(order, apply)
    newestReadOnly(order, apply)
    initial(['loaded'])
    expect(apply).toHaveBeenCalledWith(['loaded'])
  })

  it('never lets an older read replace a newer applied list', () => {
    const order = { current: createReadOrder() }
    const apply = vi.fn()
    const initial = newestReadOnly(order, apply)
    const refresh = newestReadOnly(order, apply)
    refresh(['fresh'])
    initial(['stale'])
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(['fresh'])
  })
})
