import { afterEach, describe, expect, it, vi } from 'vitest'
import { csvInspectionRows } from './csv-inspection'

describe('csvInspectionRows filter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('filters cells with ASCII capital I under a Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })
    const rows = [
      ['Title', 'Owner'],
      ['IssueBoard', 'Alice'],
      ['Other', 'Bob']
    ]

    expect('IssueBoard'.toLocaleLowerCase()).toBe('ıssueboard')
    expect(csvInspectionRows(rows, 'issue', null)).toEqual([1])
  })
})
