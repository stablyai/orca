// @vitest-environment happy-dom
import type React from 'react'
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatFileOpenContext } from '../../links/actions/native-chat-link-click-context'
import type { NativeChatFileOpener } from '../../links/actions/use-native-chat-file-link-click'
import { useNativeChatTurnDiffs } from './use-native-chat-turn-diffs'

const NO_SUBAGENT_ROWS = [] as const

function change(id: string, path: string, kind: string, diff: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      {
        type: 'tool-call',
        name: 'apply_patch',
        state: 'completed',
        input: { changes: [{ path, kind: { type: kind }, diff }] }
      }
    ]
  }
}

// Resolves chat file hrefs the way the chat's open button does: relative to the chat's directory.
const opener: Pick<NativeChatFileOpener, 'worktreePath' | 'resolvePath'> = {
  worktreePath: '/repo',
  resolvePath: (href) => {
    const route = routeNativeChatHref(href)
    if (route.kind !== 'file') {
      return null
    }
    return route.pathText.startsWith('/') ? route.pathText : `/repo/${route.pathText}`
  }
}

function wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only resolvePath.
    <NativeChatFileOpenContext value={opener as NativeChatFileOpener}>
      {children}
    </NativeChatFileOpenContext>
  )
}

it('merges a relative and an absolute spelling of one file, so a delete hides its open action', () => {
  const messages = [
    change('add', 'page.html', 'add', '<p>new</p>'),
    change('delete', '/repo/page.html', 'delete', '<p>new</p>')
  ]
  const { result } = renderHook(
    () =>
      useNativeChatTurnDiffs(
        { messages, turnKeys: ['t', 't'], liveTurnKey: 't' },
        NO_SUBAGENT_ROWS
      ),
    { wrapper }
  )
  expect(result.current.get('t')?.files.map((file) => [file.path, file.deleted])).toEqual([
    ['/repo/page.html', true]
  ])
})
