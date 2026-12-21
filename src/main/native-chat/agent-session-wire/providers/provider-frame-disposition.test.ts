import { describe, expect, it } from 'vitest'
import { classifyProviderFrame } from './provider-frame-disposition'
import { unhandledProviderFrameJournalItem } from './unhandled-provider-frame'

describe('classifyProviderFrame for claude message:result', () => {
  it('treats success subtype with is_error: true as error-surface and surfaces the journal row', () => {
    const payload = {
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'API Error: 400 invalid_request_error'
    }

    expect(classifyProviderFrame('claude', 'message:result', payload)).toBe('error-surface')

    const item = unhandledProviderFrameJournalItem('claude', 'message:result', payload)
    expect(item).not.toBeNull()
    expect(item?.classification).toBe('error-surface')
  })

  it('keeps non-error success results as status-chrome', () => {
    const payload = {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Done'
    }

    expect(classifyProviderFrame('claude', 'message:result', payload)).toBe('status-chrome')
    expect(unhandledProviderFrameJournalItem('claude', 'message:result', payload)).toBeNull()
  })
})
