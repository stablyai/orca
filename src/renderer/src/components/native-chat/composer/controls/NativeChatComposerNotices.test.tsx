// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatComposerNotices } from './NativeChatComposerNotices'

afterEach(cleanup)

it('renders a group-driven notice with its text', () => {
  render(
    <NativeChatComposerNotices
      notices={[
        {
          key: 'group-driven',
          text: 'This bot is driven by the group room. Reply in the group.',
          kind: 'group'
        }
      ]}
    />
  )
  expect(screen.getByText('This bot is driven by the group room. Reply in the group.')).toBeTruthy()
  expect(document.querySelector('li[data-notice-kind="group"]')).toBeTruthy()
})
