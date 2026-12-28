import { afterEach, describe, expect, it, vi } from 'vitest'
import { filterPickerOptions } from './picker-option-search'

describe('filterPickerOptions', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('filters option labels with ASCII capital I under a Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })
    const options = [{ label: 'IssueBoard' }, { label: 'Other' }]

    expect('IssueBoard'.toLocaleLowerCase()).toBe('ıssueboard')
    expect(filterPickerOptions(options, 'issue')).toEqual([{ label: 'IssueBoard' }])
  })
})
