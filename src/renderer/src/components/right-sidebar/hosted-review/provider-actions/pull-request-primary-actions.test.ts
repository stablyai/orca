import { describe, expect, it } from 'vitest'
import { formatPullRequestHeaderAge } from '../../checks-panel/presentation/pull-request-sidebar-header'
import { selectPullRequestAiActions, shouldUseAutoMergePrimary } from './HostedReviewStateActions'

const ai = (label: string, d = false) => ({ label, busy: false, disabled: d, onClick: () => {} })

describe('PR sidebar primary actions and header age', () => {
  it('keeps one primary, exposes secondary Fix with AI, preserves merge, labels age', () => {
    const both = selectPullRequestAiActions(ai('Resolve'), ai('Fix'), null)
    expect([both.primary?.label, both.secondaryFix?.label]).toEqual(['Resolve', 'Fix'])
    const fix = selectPullRequestAiActions(ai('Resolve', true), ai('Fix'), null)
    expect([fix.primary?.label, fix.secondaryFix]).toEqual(['Fix', null])
    expect(selectPullRequestAiActions(null, ai('Fix'), null).secondaryFix).toBeNull()
    const b = { isQueueReady: false, hasAi: false, queueReq: false, pending: true }
    const s = shouldUseAutoMergePrimary
    expect(s('disable', { ...b, directOk: true })).toBe(false)
    expect(s('disable', { ...b, hasAi: true, queueReq: true, directOk: true })).toBe(false)
    expect(s('enable', { ...b, directOk: true })).toBe(true)
    expect(s('disable', { ...b, directOk: false })).toBe(true)
    const fmt = (_k: string, fb: string, v?: Record<string, string>) =>
      fb.replace('{{time}}', v?.time ?? '')
    expect(formatPullRequestHeaderAge('2h', fmt)).toBe('Updated 2h')
    expect(formatPullRequestHeaderAge(null, fmt)).toBeNull()
  })
})
