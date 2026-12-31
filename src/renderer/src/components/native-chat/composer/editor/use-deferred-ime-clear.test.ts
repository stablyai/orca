// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useDeferredImeClear, type ImeDeferredSubmission } from './use-deferred-ime-clear'

describe('useDeferredImeClear', () => {
  it('does not settle one draft with text sent from another', () => {
    const submission: { current: ImeDeferredSubmission | null } = { current: null }
    const { result } = renderHook(() => useDeferredImeClear(submission))
    const input = document.createElement('textarea')
    input.value = 'sent'
    result.current.begin(input)
    submission.current = { scopeKey: 'a', text: 'se' }
    result.current.defer()
    input.value = 'sent more'

    result.current.settle(input, 'b')

    expect(input.value).toBe(' more')
  })
})
