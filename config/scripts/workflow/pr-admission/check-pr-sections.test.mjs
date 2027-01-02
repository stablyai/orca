import { describe, expect, it } from 'vitest'
import { checkProblemSection } from '../../../../.github/scripts/check-pr-sections.mjs'

const reason = (body) => checkProblemSection(body).reason

describe('checkProblemSection', () => {
  it('fails descriptions without a real Problem answer', () => {
    expect(reason(undefined)).toBe('missing')
    expect(reason('## Summary\n\nFixes the thing.')).toBe('missing')
    expect(reason('```md\n## Problem\n\nInside a fence.\n```')).toBe('missing')
    expect(reason('<!-- ## Problem\n\nCommented out. -->')).toBe('missing')
    expect(
      reason('## Problem\n\n<!-- What goes wrong, for whom? -->\n\n## What Changed\n\nX')
    ).toBe('empty')
    expect(reason('## Problem\n\n### Details\n\n## Why\n\nBecause.')).toBe('empty')
    expect(reason('## Problem\n\nN/A\n\n## Why\n\nBecause.')).toBe('no-reason')
    expect(reason('## Problem\n\n- n/a\n- **TODO**\n- ---')).toBe('no-reason')
    expect(reason(`## Problem\n\n${'x'.repeat(65_537)}`)).toBe('too-large')
  })

  it('passes a completed Problem answer at any heading level', () => {
    expect(reason('## Problem\n\nPushes skip the required check, so PRs merge unchecked.')).toBe(
      'ok'
    )
    expect(reason('### problem ###\nN/A until now: edits never re-ran the gate.')).toBe('ok')
  })
})
