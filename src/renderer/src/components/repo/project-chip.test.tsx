// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { ProjectChip } from './project-chip'
import { RepoMark } from './RepoMark'

afterEach(cleanup)

it('shows the same default mark as the project header for a project without an icon', () => {
  const repos: Repo[] = [
    { id: 'orca', path: '/projects/orca', displayName: 'Orca', badgeColor: '#737373', addedAt: 1 },
    {
      id: 'other',
      path: '/projects/other',
      displayName: 'Orbit',
      badgeColor: '#737373',
      addedAt: 2
    }
  ]
  useAppStore.setState({ repos })

  for (const repo of repos) {
    const header = render(<RepoMark repo={repo} />).container
    const chip = render(<ProjectChip repo={repo} />).container
    const headerLetters = header.querySelector('[style*="--mark-bg-light"]')
    const chipLetters = chip.querySelector('[style*="--mark-bg-light"]')
    expect(headerLetters).not.toBeNull()
    expect(chipLetters?.textContent).toBe(headerLetters?.textContent)
    expect(chipLetters?.getAttribute('style')).toBe(headerLetters?.getAttribute('style'))
    expect(chip.querySelector('svg')).toBeNull()
    cleanup()
  }
})
