// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { FIND_BAR_OPEN_ATTRIBUTE } from '@/lib/text-search/find-navigation-shortcut'
import { createAppCommandHandlers, type AppShortcutState } from './app-command-handlers'

// Invariant: while any in-app find bar is open, Mod+Shift+G means "previous match", so Source Control must not claim it.

afterEach(() => {
  document.body.replaceChildren()
})

it('Source Control yields its chord to every open in-app find bar', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the yield returns before any action or store read is reached.
  const state = { actions: {}, pluginCommands: [] } as unknown as AppShortcutState
  for (const className of ['terminal-search', 'markdown-preview-search', 'rich-markdown-search']) {
    const bar = document.createElement('div')
    bar.className = className
    bar.setAttribute(FIND_BAR_OPEN_ATTRIBUTE, '')
    document.body.append(bar)
    const toggle = createAppCommandHandlers(state, undefined, 'app', true).get(
      'sidebar.sourceControl.toggle'
    )
    expect(toggle?.()).toBe(false)
    bar.remove()
  }
})
