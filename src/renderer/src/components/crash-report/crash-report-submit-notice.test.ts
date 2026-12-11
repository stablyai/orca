import { describe, expect, it } from 'vitest'
import { getCrashReportSubmitFailureNotice } from './crash-report-submit-notice'

describe('getCrashReportSubmitFailureNotice', () => {
  it.each(['連線逾時。', '連線逾時！', '連線逾時？'])(
    'does not append an ASCII period after CJK sentence punctuation (%s)',
    (message) => {
      const notice = getCrashReportSubmitFailureNotice({ error: new Error(message) }, false)
      expect(notice.description).toContain(message)
      expect(notice.description).not.toContain(`${message}.`)
    }
  )

  it('appends a period when a message has no terminal punctuation', () => {
    const notice = getCrashReportSubmitFailureNotice({ error: new Error('Network error') }, false)
    expect(notice.description).toContain('Network error.')
  })
})
