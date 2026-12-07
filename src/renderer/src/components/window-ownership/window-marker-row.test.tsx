// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ProjectWindowMarkerRowView } from '@/components/sidebar/worktree-list/rows/ProjectWindowMarkerRow'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import type * as WindowOwnershipClient from '@/lib/workspace/ownership/window-ownership-client'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store'
import {
  contrastRatio,
  hexToRgb,
  mix,
  over,
  type Rgba
} from '../../../../shared/color/rgba-contrast'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectWindowMarkerRow } from '../../../../shared/sidebar-list/row-types'

const focusWindowByKeyMock = vi.fn(async (_windowKey: string) => true)
vi.mock('@/lib/workspace/ownership/window-ownership-client', async () => {
  const actual = await vi.importActual<typeof WindowOwnershipClient>(
    '@/lib/workspace/ownership/window-ownership-client'
  )
  return {
    ...actual,
    focusWindowByKey: (...args: Parameters<typeof actual.focusWindowByKey>) =>
      focusWindowByKeyMock(...args)
  }
})

const mainCss = readFileSync(join(import.meta.dirname, '../../assets/main.css'), 'utf8')

function readBlock(css: string, selector: string): string {
  const regex = new RegExp(
    `(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([\\s\\S]*?)\\n\\}`
  )
  const match = regex.exec(css)
  expect(match, `CSS block for ${selector}`).not.toBeNull()
  return match![2]
}

function readToken(block: string, name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(block)
  expect(match, `token ${name}`).not.toBeNull()
  return match![1].trim()
}

function parsePercent(value: string): number {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(value)
  expect(match, `percentage ${value}`).not.toBeNull()
  return Number(match![1])
}

const demoRepo: Repo = {
  id: 'repo-orca',
  path: '/repos/orca',
  displayName: 'orca',
  badgeColor: '#f59e0b',
  addedAt: 1
}

afterEach(() => {
  focusWindowByKeyMock.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('window marker row contrast and surface contract', () => {
  it('keeps name >= 4.5:1 and secondary >= 3:1 in both light and dark themes from main.css tokens', () => {
    const lightBlock = readBlock(mainCss, ':root')
    const darkBlock = readBlock(mainCss, '.dark')

    for (const [theme, block] of [
      ['light', lightBlock],
      ['dark', darkBlock]
    ] as const) {
      const bg = hexToRgb(readToken(block, '--worktree-sidebar'))
      const fg = hexToRgb(readToken(block, '--worktree-sidebar-foreground'))
      const namePct = parsePercent(readToken(block, '--window-marker-name-mix'))
      const secondaryPct = parsePercent(readToken(block, '--window-marker-secondary-mix'))
      const hoverNamePct = parsePercent(readToken(block, '--window-marker-hover-name-mix'))
      const hoverSecondaryPct = parsePercent(
        readToken(block, '--window-marker-hover-secondary-mix')
      )
      const hoverBgPct = parsePercent(readToken(block, '--window-marker-hover-bg-mix'))

      const restName = mix(fg, bg, namePct)
      const restSecondary = mix(fg, bg, secondaryPct)
      const hoverWash: Rgba = [fg[0], fg[1], fg[2], hoverBgPct / 100]
      const hoverBg = over(hoverWash, bg)
      const hoverName = mix(fg, bg, hoverNamePct)
      const hoverSecondary = mix(fg, bg, hoverSecondaryPct)

      expect(contrastRatio(restName, bg), `${theme} rest name`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(restSecondary, bg), `${theme} rest secondary`).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(hoverName, hoverBg), `${theme} hover name`).toBeGreaterThan(
        contrastRatio(restName, bg)
      )
      expect(contrastRatio(hoverSecondary, hoverBg), `${theme} hover secondary`).toBeGreaterThan(
        contrastRatio(restSecondary, bg)
      )
    }

    const markerRule = readBlock(mainCss, '.window-marker-row')
    expect(markerRule).not.toContain('dashed')
    expect(mainCss).toContain('.window-marker-row [data-window-marker-avatar]')
    expect(mainCss).toContain('filter: grayscale(1);')
    expect(mainCss).toContain('opacity: 0.4;')
    expect(mainCss).toContain('.window-marker-row:hover [data-window-marker-avatar]')
    expect(mainCss).toContain('.window-marker-row [data-window-marker-badge]')
    expect(mainCss).toContain('.window-marker-row:hover [data-window-marker-badge]')
  })

  it('renders popped-out workspace rows with option D surface, window icon in timestamp slot, no dashes, and leaves owned rows untouched', () => {
    const wt = makeWorktree({
      id: 'repo-orca::/workspaces/orca/feat-popout',
      repoId: demoRepo.id,
      path: '/workspaces/orca/feat-popout',
      branch: 'refs/heads/feat-popout',
      displayName: 'feat-popout',
      lastActivityAt: 1_700_000_000_000
    })
    useAppStore.setState({
      worktreeCardsIntroChoice: 'v2'
    })

    const popped = render(
      <TooltipProvider>
        <WorktreeCard
          worktree={wt}
          repo={demoRepo}
          isActive={false}
          onActivate={() => {}}
          windowMarkerOwnerKey="win-2"
          windowMarkerLabel="Window 2"
        />
      </TooltipProvider>
    )
    const poppedSurface = popped.container.querySelector('[data-worktree-card-marker="true"]')
    expect(poppedSurface).not.toBeNull()
    expect(poppedSurface?.className).toContain('window-marker-row')
    expect(poppedSurface?.className).not.toContain('border-dashed')
    expect(poppedSurface?.querySelector('[data-worktree-card-slot="time"]')).toBeNull()
    expect(poppedSurface?.querySelector('svg.lucide-moon')).toBeNull()
    const poppedBadge = poppedSurface?.querySelector('[data-window-marker-badge="win-2"]')
    expect(poppedBadge?.getAttribute('aria-label')).toBe('Popped out, click to show')
    expect(poppedBadge?.querySelector('svg.lucide-app-window')).not.toBeNull()
    popped.unmount()

    const owned = render(
      <TooltipProvider>
        <WorktreeCard worktree={wt} repo={demoRepo} isActive={false} onActivate={() => {}} />
      </TooltipProvider>
    )
    const ownedSurface = owned.container.querySelector('[data-worktree-card-surface="true"]')
    expect(ownedSurface?.getAttribute('data-worktree-card-marker')).toBeNull()
    expect(ownedSurface?.className).not.toContain('window-marker-row')
    expect(ownedSurface?.querySelector('[data-window-marker-badge]')).toBeNull()
    expect(ownedSurface?.querySelector('[data-worktree-card-slot="time"]')).not.toBeNull()
    owned.unmount()
  })

  it('renders project marker rows with option D surface, greyscale avatar hook, trailing window icon, and focuses the window on click', () => {
    const row: ProjectWindowMarkerRow = {
      type: 'project-window-marker',
      key: 'project-window:win-4:repo-orca',
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: demoRepo.id,
      repo: demoRepo,
      label: 'orca',
      windowKey: 'win-4',
      windowNumber: 4,
      worktreeRefs: []
    }

    const { container } = render(
      <TooltipProvider>
        <ProjectWindowMarkerRowView row={row} />
      </TooltipProvider>
    )
    const surface = container.querySelector('[data-project-window-marker="win-4"]')
    expect(surface).not.toBeNull()
    expect(surface?.className).toContain('window-marker-row')
    expect(surface?.className).not.toContain('border-dashed')
    expect(surface?.querySelector('[data-window-marker-avatar]')).not.toBeNull()
    const label = Array.from(surface?.querySelectorAll('span') ?? []).find(
      (node) => node.textContent === 'orca'
    )
    expect(label?.className).toContain('font-normal')
    expect(label?.className).not.toContain('font-semibold')
    const badge = surface?.querySelector('[data-window-marker-badge="win-4"]')
    expect(badge?.getAttribute('aria-label')).toBe('Popped out, click to show')
    expect(badge?.querySelector('svg.lucide-app-window')).not.toBeNull()

    fireEvent.click(surface!)
    expect(focusWindowByKeyMock).toHaveBeenCalledWith('win-4')
  })
})
