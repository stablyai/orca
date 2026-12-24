// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { RichMarkdownSlashMenu } from './RichMarkdownSlashMenu'

afterEach(cleanup)

it('names the slash command result list for screen readers', () => {
  render(
    <RichMarkdownSlashMenu
      editor={null}
      slashMenu={{ query: '', from: 0, to: 0, left: 0, top: 0 }}
      filteredCommands={[]}
      selectedIndex={0}
      onImagePick={() => {}}
      onEmojiPick={() => {}}
      onClose={() => {}}
    />
  )

  expect(screen.getByRole('listbox', { name: 'Slash commands' })).toBeTruthy()
})
