// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatTurnDiffs,
  type NativeChatTurnDiff
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { NativeChatLinkProviders } from '../../links/actions/NativeChatLinkProviders'
import type { NativeChatFileOpener } from '../../links/actions/use-native-chat-file-link-click'
import {
  DEFAULT_ROW_TYPOGRAPHY,
  estimateNativeChatRowHeight
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import { computeTurnDiffDisplayPaths, NativeChatTurnDiffRollup } from './NativeChatTurnDiffRollup'

function makeEditMessage(id: string, path: string, patch: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      { type: 'tool-call', name: 'Diff', input: { path } },
      { type: 'tool-result', output: patch }
    ]
  }
}

function buildTurnDiff(
  files: { path: string; patch: string }[],
  truncated = false
): NativeChatTurnDiff {
  const messages = files.map((entry, idx) => makeEditMessage(`m-${idx}`, entry.path, entry.patch))
  const derived = nativeChatTurnDiffs(
    messages,
    messages.map(() => 'turn')
  ).get('turn')!
  return { ...derived, truncated }
}

function makeOpener(openSpy = vi.fn()): NativeChatFileOpener {
  return {
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    resolvePath: (href) => `/repo/${decodeURIComponent(href.split(':').pop() ?? '')}`,
    destinationFor: () => 'editor',
    open: openSpy
  }
}

function renderRollup(diff: NativeChatTurnDiff, opener: NativeChatFileOpener = makeOpener()) {
  return render(
    <TooltipProvider>
      <NativeChatLinkProviders links={{ onLinkClick: undefined, openFile: opener }}>
        <NativeChatTurnDiffRollup diff={diff} />
      </NativeChatLinkProviders>
    </TooltipProvider>
  )
}

afterEach(cleanup)

describe('computeTurnDiffDisplayPaths', () => {
  it('strips worktree/scratch prefixes and resolves duplicate basenames in one pass with intact-dir fallback', () => {
    const deep = Array.from({ length: 20 }, (_, i) => `d${i}`).join('/')
    const result = computeTurnDiffDisplayPaths(
      [
        { path: `/repo/packages/server/${deep}/index.ts` },
        { path: `/repo/packages/web/${deep}/index.ts` },
        { path: '/repo/packages/mobile/src/auth/index.ts' },
        { path: '/repo/src/auth/index.ts' },
        { path: '/Users/alex/Library/Application Support/orca/chat-scratch/sess-1/report.md' },
        { path: '/Users/alex/Library/Application Support/orca/chat-scratch/sess-2/report.md' },
        { path: '/Users/alex/Library/Application Support/orca/chat-scratch/sess-3/unique.md' },
        { path: '/repo/src/renderer/src/components/native-chat/tools/diffs/Rollup.tsx' }
      ],
      '/repo'
    )
    expect(result[0]).toMatchObject({
      name: 'index.ts',
      compactDir: `packages/server/${deep}`,
      isDuplicate: true
    })
    expect(result[1]).toMatchObject({
      name: 'index.ts',
      compactDir: `packages/web/${deep}`,
      isDuplicate: true
    })
    expect(result[2]).toMatchObject({
      name: 'index.ts',
      compactDir: 'packages/mobile/src/auth',
      isDuplicate: true
    })
    expect(result[3]).toMatchObject({
      name: 'index.ts',
      compactDir: 'src/auth',
      isDuplicate: true
    })
    // Colliding scratch basenames fall back to their full directory so labels stay distinguishable.
    expect(result[4].compactDir).toContain('sess-1')
    expect(result[5].compactDir).toContain('sess-2')
    expect(result[4].compactDir).not.toBe(result[5].compactDir)
    // Unique scratch and deep worktree paths stay compact.
    expect(result[6]).toMatchObject({
      name: 'unique.md',
      compactDir: 'chat-scratch',
      isDuplicate: false
    })
    expect(result[7]).toMatchObject({
      name: 'Rollup.tsx',
      compactDir: '…/tools/diffs',
      isDuplicate: false
    })
  })
})

describe('NativeChatTurnDiffRollup invariants', () => {
  it('omits empty turns and keeps consistent header + single-edit deduplicated diff on 1 file', () => {
    const empty = renderRollup({ files: [], added: 0, removed: 0, truncated: false })
    expect(empty.container.firstChild).toBeNull()
    empty.unmount()

    const openSpy = vi.fn()
    const single = buildTurnDiff([{ path: '/repo/src/app.ts', patch: '@@ -1 +1 @@\n-old\n+new' }])
    const { container } = renderRollup(single, makeOpener(openSpy))
    expect(screen.getByText('1 changed file')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull()

    const openBtn = container.querySelector<HTMLButtonElement>('button[data-turn-diff-col="open"]')!
    const diffBtn = container.querySelector<HTMLButtonElement>('button[data-turn-diff-col="diff"]')!
    expect(openBtn).toBeTruthy()
    expect(diffBtn.getAttribute('aria-expanded')).toBe('false')
    // Computed accessible name + description via DiffLineCounts wrapper (visual digits aria-hidden, no duplicate sr-only).
    expect(
      within(container).getByRole('button', {
        name: 'Show diff: /repo/src/app.ts',
        description: '1 lines added, 1 lines deleted'
      })
    ).toBe(diffBtn)
    expect(container.querySelectorAll('[data-turn-diff-row] .sr-only').length).toBe(2)
    expect(container.querySelector('[data-turn-diff-patch]')).toBeNull()

    fireEvent.click(openBtn)
    expect(openSpy).toHaveBeenCalledTimes(1)

    fireEvent.click(diffBtn)
    expect(diffBtn.getAttribute('aria-expanded')).toBe('true')
    const patchId = diffBtn.getAttribute('aria-controls')!
    const patchEl = document.getElementById(patchId)
    expect(patchEl).toBeTruthy()
    // Single-edit file uses compactHeader: no duplicate inner disclosure button inside the patch.
    expect(patchEl?.querySelectorAll('button[aria-expanded]').length).toBe(0)

    // Zero-count file omits aria-describedby so there is no dangling or empty description reference.
    const zeroCount = {
      ...single,
      added: 0,
      removed: 0,
      files: [{ ...single.files[0], added: 0, removed: 0 }]
    }
    const zeroView = renderRollup(zeroCount)
    const zeroDiffBtn = within(zeroView.container).getByRole('button', {
      name: 'Show diff: /repo/src/app.ts',
      description: ''
    })
    expect(zeroDiffBtn.getAttribute('aria-describedby')).toBeNull()
    zeroView.unmount()
  })

  it('offers truthful Expand all only for 2..5 files, keeps deleted Open inert, and supports Arrow/Escape keyboard flow', () => {
    const fiveDiff = buildTurnDiff([
      { path: '/repo/a/index.ts', patch: '@@ -1 +1 @@\n-a\n+b' },
      {
        path: '/repo/old.ts',
        patch:
          'diff --git a/old.ts b/old.ts\ndeleted file mode 100644\n--- a/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone'
      },
      { path: '/repo/b/index.ts', patch: '@@ -1 +1 @@\n-c\n+d' }
    ])
    const { container } = renderRollup(fiveDiff)

    // Deleted row has inert open label, never a focusable open button, while Diff button stays reachable.
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-turn-diff-row]'))
    expect(rows[1].querySelector('button[data-turn-diff-col="open"]')).toBeNull()
    expect(rows[1].querySelector('[aria-disabled="true"]')).toBeTruthy()
    expect(rows[1].querySelector('button[data-turn-diff-col="diff"]')).toBeTruthy()
    // Duplicate filename (index.ts) is protected from shrinking before its duplicate directory path truncates.
    const dupNameEl = Array.from(rows[0].querySelectorAll('span')).find(
      (el) => el.textContent === 'index.ts'
    )
    expect(dupNameEl?.className).toContain('shrink-0')
    expect(dupNameEl?.className).toContain('max-w-[65%]')

    // Truthful Expand all / Collapse all for 3 files.
    const expandAll = screen.getByRole('button', { name: 'Expand all' })
    fireEvent.click(expandAll)
    expect(container.querySelectorAll('[data-turn-diff-patch]').length).toBe(3)
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }))
    expect(container.querySelectorAll('[data-turn-diff-patch]').length).toBe(0)

    // ArrowDown on Open column skips the deleted middle row directly to row 2.
    const row0Open = rows[0].querySelector<HTMLButtonElement>('button[data-turn-diff-col="open"]')!
    const row2Open = rows[2].querySelector<HTMLButtonElement>('button[data-turn-diff-col="open"]')!
    row0Open.focus()
    fireEvent.keyDown(row0Open, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(row2Open)

    // Expand row 1 (deleted) diff, then Escape from inside the open patch collapses and restores focus.
    const row1Diff = rows[1].querySelector<HTMLButtonElement>('button[data-turn-diff-col="diff"]')!
    row1Diff.focus()
    fireEvent.click(row1Diff)
    expect(row1Diff.getAttribute('aria-expanded')).toBe('true')
    const patchInside = document.getElementById(row1Diff.getAttribute('aria-controls')!)!
    const copyBtn = patchInside.querySelector<HTMLButtonElement>('button')!
    copyBtn.focus()
    fireEvent.keyDown(copyBtn, { key: 'Escape' })
    expect(row1Diff.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(row1Diff)

    // Re-expand and Escape directly from the Diff button itself.
    fireEvent.click(row1Diff)
    expect(row1Diff.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(row1Diff, { key: 'Escape' })
    expect(row1Diff.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(row1Diff)
  })

  it('shows all 6 files without an inert Show fewer toggle and bounds collapsed 60-file work until expanded', () => {
    const six = buildTurnDiff(
      Array.from({ length: 6 }, (_, idx) => ({
        path: `/repo/src/six-${idx + 1}.ts`,
        patch: '@@ -1 +1 @@\n-a\n+b'
      }))
    )
    const sixView = renderRollup(six)
    expect(sixView.container.querySelectorAll('[data-turn-diff-row]').length).toBe(6)
    expect(screen.queryByRole('button', { name: 'Show fewer' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).toBeNull()
    sixView.unmount()

    const sixty = buildTurnDiff(
      Array.from({ length: 60 }, (_, idx) => ({
        path:
          idx === 0
            ? '/repo/packages/a/src/shared/index.ts'
            : idx === 20
              ? '/repo/packages/b/src/shared/index.ts'
              : `/repo/src/item-${idx + 1}.ts`,
        patch: '@@ -1 +1 @@\n-a\n+b'
      }))
    )
    const { container } = renderRollup(sixty)
    expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull()
    expect(container.querySelectorAll('[data-turn-diff-row]').length).toBe(5)
    // Collapsed slice processes only the 5 visible files, so hidden duplicate #20 is not scanned.
    const firstRow = container.querySelector(
      '[data-turn-diff-row="/repo/packages/a/src/shared/index.ts"]'
    )!
    expect(firstRow.textContent).toContain('…/src/shared')

    fireEvent.click(screen.getByRole('button', { name: 'Show 55 more' }))
    expect(container.querySelectorAll('[data-turn-diff-row]').length).toBe(60)
    // After expansion, both colliding visible files get distinct intact-directory labels.
    expect(
      container.querySelector('[data-turn-diff-row="/repo/packages/a/src/shared/index.ts"]')
        ?.textContent
    ).toContain('packages/a/src/shared')
    expect(
      container.querySelector('[data-turn-diff-row="/repo/packages/b/src/shared/index.ts"]')
        ?.textContent
    ).toContain('packages/b/src/shared')
    const list = screen.getByRole('list', { name: 'Changed files' })
    expect(list.className).toContain('max-h-72')
    expect(list.className).toContain('overflow-y-auto')

    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(container.querySelectorAll('[data-turn-diff-row]').length).toBe(5)
  })

  it('estimates single-file and multi-file turn diffs with consistent 1-row header and 30px row height', () => {
    const baseContent = {
      role: 'assistant' as const,
      textLines: 0,
      userFolds: false,
      imageCount: 0,
      toolCount: 0,
      subagentGroupCount: 0,
      backgroundTaskCount: 0
    }
    expect(
      estimateNativeChatRowHeight(
        baseContent,
        { hasReceipt: false, hasStatus: false, hasTurnDiff: true, turnDiffFileCount: 1 },
        DEFAULT_ROW_TYPOGRAPHY
      )
    ).toBe(60)
    expect(
      estimateNativeChatRowHeight(
        baseContent,
        { hasReceipt: false, hasStatus: false, hasTurnDiff: true, turnDiffFileCount: 10 },
        DEFAULT_ROW_TYPOGRAPHY
      )
    ).toBe(210)
  })
})
