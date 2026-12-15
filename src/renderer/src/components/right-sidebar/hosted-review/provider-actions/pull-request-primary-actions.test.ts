import { describe, expect, it } from 'vitest'
import { formatPullRequestHeaderAge } from '../../checks-panel/presentation/pull-request-sidebar-header'
import { selectPullRequestAiAction, shouldUseAutoMergePrimary } from './HostedReviewStateActions'

const ai = (label: string, d = false) => ({ label, busy: false, disabled: d, onClick: () => {} })

describe('PR sidebar primary actions and header age', () => {
  it('keeps Fix with AI available, preserves direct merge, and labels Updated age', () => {
    const both = selectPullRequestAiAction(ai('Resolve'), ai('Fix'), null)
    expect([both?.label, both?.secondary?.label]).toEqual(['Resolve', 'Fix'])
    expect(selectPullRequestAiAction(ai('Resolve', true), ai('Fix'), null)?.label).toBe('Fix')
    expect(selectPullRequestAiAction(ai('Resolve'), null, ai('Address'))?.secondary).toBeUndefined()
    const b = { isQueueReady: false, hasAi: false, queueReq: false, pending: true }
    expect(shouldUseAutoMergePrimary('disable', { ...b, directOk: true })).toBe(false)
    expect(
      shouldUseAutoMergePrimary('disable', { ...b, hasAi: true, queueReq: true, directOk: true })
    ).toBe(false)
    expect(shouldUseAutoMergePrimary('enable', { ...b, directOk: true })).toBe(true)
    expect(shouldUseAutoMergePrimary('disable', { ...b, directOk: false })).toBe(true)
    const fmt = (_k: string, fb: string, v?: Record<string, string>) =>
      fb.replace('{{time}}', v?.time ?? '')
    expect(formatPullRequestHeaderAge('2h', fmt)).toBe('Updated 2h')
    expect(formatPullRequestHeaderAge(null, fmt)).toBeNull()
  })
})
