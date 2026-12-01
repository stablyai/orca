// @vitest-environment happy-dom
// Security boundary: host/Git text must stay React text, never translation markup.
import { useMemo } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { TranslationScopeContext, type Translate } from '@/i18n/use-translate'
import type { PreservedBranchForceDeleteFailure } from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import {
  parseBatchRowTemplate,
  preservedBranchFailureDescription,
  PreservedBranchFailureList,
  type PreservedBranchFailureEntry
} from './preserved-branch-failure-rows'

afterEach(cleanup)

function entry(
  branchName: string,
  detail: string,
  refusalCode: PreservedBranchForceDeleteFailure['refusalCode'] = null
): PreservedBranchFailureEntry {
  return { key: branchName, branchName, failure: { ok: false, error: detail, detail, refusalCode } }
}

function scopeWithBatchRow(batchRow: string | undefined): { t: Translate; intlLocale: string } {
  return {
    t: (key, fallback, options) =>
      batchRow !== undefined && key === 'workspaceDeletion.branchRefusal.batchRow'
        ? batchRow
        : translate(key, fallback, options),
    intlLocale: 'en'
  }
}

function ListWithBatchRow({
  failures,
  batchRow
}: {
  failures: PreservedBranchFailureEntry[]
  batchRow?: string
}): React.JSX.Element {
  const scope = useMemo(() => scopeWithBatchRow(batchRow), [batchRow])
  return (
    <TranslationScopeContext.Provider value={scope}>
      <PreservedBranchFailureList failures={failures} onRetry={() => {}} />
    </TranslationScopeContext.Provider>
  )
}

function renderList(failures: PreservedBranchFailureEntry[], batchRow?: string): HTMLElement {
  return render(<ListWithBatchRow failures={failures} batchRow={batchRow} />).container
}

function rows(container: HTMLElement): string[] {
  return [...container.querySelectorAll('li')].map((row) => row.textContent ?? '')
}

function details(): HTMLElement {
  return screen.getByRole('button', { name: 'Details' })
}

describe('PreservedBranchFailureList', () => {
  it('renders slot-like and HTML-like host text as escaped text', () => {
    const branch = 'a<reason/>b"<img src=x onerror=1>'
    const container = renderList([entry(branch, '<0>x</0> & <b>')])
    fireEvent.click(details())
    expect(container.querySelector('img, b')).toBeNull()
    const block = container.querySelector('[tabindex="0"]')
    expect(block?.innerHTML).toContain('&lt;0&gt;x&lt;/0&gt; &amp; &lt;b&gt;</bdi>')
    expect(block?.textContent).toBe(`${branch}: <0>x</0> & <b>`)
    expect(rows(container)).toEqual([`${branch}: Unexpected error.`])
  })

  it('caps rows at three, keeps Details collapsed, and lists every unexpected failure when opened', () => {
    const container = renderList([
      entry('b0', 'raw', 'host_multiple_pending'),
      entry('b1', 'runtime_unavailable', 'runtime_unavailable'),
      entry('b2', 'fatal: one\n  hint: two'),
      entry('b3', 'repo_not_found', 'project_unavailable'),
      entry('b4', 'invalid', 'invalid_branch_name'),
      entry('b5', 'fatal: hidden')
    ])
    expect(rows(container)).toEqual([
      'b0: Pending on more than one host.',
      'b1: Host unavailable.',
      'b2: Unexpected error.',
      '+3 more'
    ])
    expect(container.querySelectorAll('li')[3].className).toContain('text-muted-foreground')
    const toggle = details()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.firstChild?.textContent).toBe('Details')
    expect(toggle.lastElementChild?.tagName.toLowerCase()).toBe('svg')
    expect(container.querySelector('[tabindex="0"]')).toBeNull()
    expect(toggle.parentElement?.className).toContain('justify-between')
    expect(toggle.parentElement?.lastElementChild?.textContent).toBe('Retry')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const block = container.querySelector('[tabindex="0"]')
    expect(block?.getAttribute('aria-label')).toBe('Details')
    expect(block?.id).toBe(toggle.getAttribute('aria-controls'))
    expect(block?.textContent).toBe('b2: fatal: one\n  hint: twob5: fatal: hidden')
  })

  it('right-aligns Retry alone when every failure is classified', () => {
    renderList([entry('b0', 'runtime_unavailable', 'runtime_unavailable')])
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Retry' }).parentElement?.className).toBe(
      'flex justify-end'
    )
  })

  it('follows a translation that reorders the slots', () => {
    const container = renderList(
      [entry('feature', 'runtime_unavailable', 'runtime_unavailable')],
      '<reason/> — <branch/>'
    )
    expect(rows(container)).toEqual(['Host unavailable. — feature'])
  })

  it.each([
    '<branch/>: <reason/> <branch/>',
    '<branch class="x"/>: <reason/>',
    '<branch><reason/></branch>',
    '<branch/>: <reason />',
    '<reason/> only'
  ])('falls back to English for a translation that breaks the slot contract: %s', (template) => {
    expect(parseBatchRowTemplate(template)).toBeNull()
    const container = renderList(
      [entry('feature', 'runtime_unavailable', 'runtime_unavailable')],
      template
    )
    expect(rows(container)).toEqual(['feature: Host unavailable.'])
  })
})

describe('preservedBranchFailureDescription', () => {
  it('shows an unexpected error with collapsed Details holding the full Git text', () => {
    const { container } = render(
      preservedBranchFailureDescription({
        ok: false,
        error: 'x',
        detail: 'fatal: <x> &\n\tindented',
        refusalCode: null
      })
    )
    expect(container.textContent).toBe('Unexpected error.Details')
    fireEvent.click(details())
    expect(container.querySelector('[tabindex="0"]')?.textContent).toBe('fatal: <x> &\n\tindented')
  })

  it('shows a classified refusal without Details', () => {
    const { container } = render(
      preservedBranchFailureDescription({
        ok: false,
        error: 'x',
        detail: 'x',
        refusalCode: 'host_multiple_pending'
      })
    )
    expect(container.textContent).toBe('Pending on more than one host.')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
