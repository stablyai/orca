import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { nativeChatExplicitFileDestination } from './use-native-chat-file-link-click'

it('opens a chat Markdown file in the editor, where notes can quote a selection', () => {
  for (const path of ['/repo/docs/notes.md', '/repo/docs/page.mdx']) {
    expect(nativeChatExplicitFileDestination(useAppStore.getState(), 'wt-1', path)).toBe('editor')
  }
})
