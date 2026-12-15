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
      fb.replace('{{duration}}', v?.duration ?? '')
    const now = Date.parse('2026-12-15T12:00:00Z')
    expect(formatPullRequestHeaderAge('2026-12-15T11:59:30Z', now, fmt)).toBe('just now')
    expect(formatPullRequestHeaderAge('2026-12-15T11:31:00Z', now, fmt)).toBe('29m ago')
    expect(formatPullRequestHeaderAge('2026-12-09T12:00:00Z', now, fmt)).toBe('6d ago')
    expect(formatPullRequestHeaderAge(null, now, fmt)).toBeNull()
  })
})
