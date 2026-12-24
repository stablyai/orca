// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { BotItemMarkdown } from './BotItemMarkdown'

afterEach(cleanup)

it.each(['inline', 'compact'] as const)('embeds GitHub attachment videos in %s mode', (mode) => {
  const text = 'https://github.com/user-attachments/assets/00000000-0000-0000-0000-000000000000'
  const { container } = render(<BotItemMarkdown text={text} commentImages={mode} />)
  expect(container.querySelector('video')?.getAttribute('src')).toBe(text)
})
