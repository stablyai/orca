// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { GitHubMarkdownComposerTabbar } from './github-markdown-composer-tabbar'

afterEach(cleanup)

it('names the markdown composer tab bar for screen readers', () => {
  render(
    <GitHubMarkdownComposerTabbar activeTab="write" onTabChange={() => {}}>
      {null}
    </GitHubMarkdownComposerTabbar>
  )
  expect(screen.getByRole('tablist', { name: 'Markdown' })).toBeTruthy()
})
