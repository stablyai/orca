import { describe, expect, it } from 'vitest'
import { SqlJournalReopenMarks } from './journal-sql-reopen-marks'

// A restart floor and a close floor stand apart: a failed close mark keeps its part held for the
// person, and neither mark's commit retires the other's floor.
const owed = (since: number) => async () => ({ awaits: true, epoch: 'e', since })
const failing = async (): Promise<number | null> => {
  throw new Error('write failed')
}

describe('SqlJournalReopenMarks', () => {
  it('keeps a failed close floor as the held part of the boundary', async () => {
    const marks = new SqlJournalReopenMarks()
    marks.adopt({ epoch: 'e', sequence: 20 })
    await expect(marks.mark(owed(8), failing, undefined, 'close')).rejects.toThrow()
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 20, held: 8 })
  })

  it('retires only the floor whose mark committed', async () => {
    const marks = new SqlJournalReopenMarks()
    marks.adopt({ epoch: 'e', sequence: 20 })
    await expect(marks.mark(owed(8), failing, undefined, 'close')).rejects.toThrow()
    await marks.mark(owed(20), async () => 20, undefined, 'restart')
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 8, held: 8 })
    await marks.mark(owed(8), async () => 8, undefined, 'split')
    expect(marks.floor()).toBeNull()
  })

  it('reads a close floor from another epoch as no held part', async () => {
    const marks = new SqlJournalReopenMarks()
    await expect(
      marks.mark(
        async () => ({ awaits: true, epoch: 'old', since: 8 }),
        failing,
        undefined,
        'close'
      )
    ).rejects.toThrow()
    marks.adopt({ epoch: 'e', sequence: 20 })
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 20 })
  })

  it('keeps a failed close floor over a stale restart floor from an older epoch', async () => {
    const marks = new SqlJournalReopenMarks()
    marks.adopt({ epoch: 'old', sequence: 20 })
    await expect(marks.mark(owed(8), failing, undefined, 'close')).rejects.toThrow()
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 8, held: 8 })
  })

  it('drops both floors when the chat moves to another epoch, and keeps them within it', async () => {
    const marks = new SqlJournalReopenMarks()
    marks.adopt({ epoch: 'e', sequence: 20 })
    await expect(marks.mark(owed(8), failing, undefined, 'close')).rejects.toThrow()
    marks.keepEpoch('e')
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 20, held: 8 })
    marks.keepEpoch('next')
    expect(marks.floor()).toBeNull()
  })

  it('does not let a later, smaller close mark retire a higher failed one', async () => {
    const marks = new SqlJournalReopenMarks()
    await expect(marks.mark(owed(20), failing, undefined, 'close')).rejects.toThrow()
    await marks.mark(owed(8), async () => 8, undefined, 'close')
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 20, held: 20 })
  })

  it('keeps a failed lost-conversation floor apart from a close and a restart', async () => {
    const marks = new SqlJournalReopenMarks()
    await expect(marks.mark(owed(30), failing, undefined, 'lost-conversation')).rejects.toThrow()
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 0, lost: 30 })
    await expect(marks.mark(owed(8), failing, undefined, 'close')).rejects.toThrow()
    marks.adopt({ epoch: 'e', sequence: 20 })
    expect(marks.floor()).toEqual({ epoch: 'e', sequence: 20, held: 8, lost: 30 })
  })
})
