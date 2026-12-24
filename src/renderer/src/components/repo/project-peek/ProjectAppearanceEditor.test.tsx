// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { ProjectAppearanceEditor } from './ProjectAppearanceEditor'

afterEach(cleanup)

const repo: Repo = {
  id: 'r1',
  path: '/tmp/r1',
  displayName: 'orca',
  badgeColor: '#8b5cf6',
  repoIcon: null,
  addedAt: 1,
  worktreeBaseRef: 'origin/main',
  upstream: null
}

function renderEditor(repoIcon: RepoIcon | null): void {
  render(
    <TooltipProvider>
      <ProjectAppearanceEditor
        repo={{ ...repo, repoIcon }}
        remote={null}
        autoColor="#737373"
        appearanceEpoch={0}
        intendedIcon={() => repoIcon}
        updateRepo={async () => true}
      />
    </TooltipProvider>
  )
}

function selectTab(name: string): void {
  // Radix tabs activate on mousedown, not click.
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })
}

it('names the icon-style tab bar for screen readers', () => {
  renderEditor(null)
  expect(screen.getByRole('tablist', { name: 'Project icon' })).toBeTruthy()
})

it('shows the Color row for Letters and Icon but never for Image, whatever icon is saved', () => {
  const savedImage: RepoIcon = {
    type: 'image',
    src: 'data:image/png;base64,AA==',
    source: 'upload'
  }
  for (const saved of [null, savedImage]) {
    renderEditor(saved)
    for (const [tab, hasColor] of [
      ['Letters', true],
      ['Image', false],
      ['Icon', true],
      ['Image', false]
    ] as const) {
      selectTab(tab)
      expect(screen.getByRole('tab', { name: tab }).getAttribute('data-state')).toBe('active')
      expect(screen.queryByText('Color') !== null).toBe(hasColor)
    }
    cleanup()
  }
})
