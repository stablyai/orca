// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { DiffSectionHeader } from './DiffSectionHeader'

afterEach(cleanup)

it('keeps the spoken line counts outside the wrapper a narrow header hides', () => {
  render(
    <DiffSectionHeader
      path="src/app.ts"
      dirty={false}
      collapsed={false}
      added={2}
      removed={1}
      onToggle={() => {}}
      onOpenSection={() => {}}
      openSectionTitle="Open"
    />
  )
  // main.css sets display:none on .diff-section-header-counts below 16rem, which also hides descendants from AT.
  const spoken = screen.getByText('2 lines added, 1 lines deleted')
  expect(spoken.closest('.diff-section-header-counts')).toBeNull()
})
