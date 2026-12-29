// @vitest-environment happy-dom
import { cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatTurnDiff } from '#shared/native-chat/tools/native-chat-turn-diffs'
import { NativeChatTurnDiffRollup } from '../../tools/diffs/NativeChatTurnDiffRollup'
import {
  useNativeChatSettledTurnFold,
  useNativeChatTurnFoldMotion
} from './use-native-chat-turn-fold-motion'

const turnKey = 'turn-1'
const nextTurnKey = 'turn-2'
const quietTurnKeys = new Set<string>()
const running = { startedAt: 0, workedSeconds: null, thinking: false }
const diff: NativeChatTurnDiff = {
  files: ['a.ts', 'b.ts'].map((path, fileIndex) => ({
    path,
    added: 1,
    removed: 0,
    truncated: false,
    deleted: false,
    target: { messageId: 'edit', editKey: 'edit', fileIndex },
    edits: []
  })),
  added: 2,
  removed: 0,
  truncated: false
}

afterEach(cleanup)

it('folds the finished turn when only the default-open changed-files summary is expanded', () => {
  const container = document.body.appendChild(document.createElement('div'))
  const viewport = render(null, { container })
  const scrollRef = { current: container }
  const motion = renderHook(
    (settled: boolean) => {
      const { expandedTurnIds, turnChange } = useNativeChatTurnFoldMotion({
        scrollRef,
        transcriptKey: 'chat',
        isVisible: true,
        isWorking: true,
        liveTurnKey: settled ? nextTurnKey : turnKey,
        turnKeys: [turnKey, nextTurnKey],
        turnStatuses: {
          active: running,
          completedByTurn: settled ? { [turnKey]: { ...running, workedSeconds: 2 } } : {}
        },
        reading: false
      })
      useNativeChatSettledTurnFold(turnChange, quietTurnKeys)
      return expandedTurnIds
    },
    { initialProps: false }
  )

  viewport.rerender(
    createElement(
      TooltipProvider,
      null,
      createElement(
        'div',
        { 'data-native-chat-turn-key': turnKey },
        createElement(NativeChatTurnDiffRollup, { diff, turnKey })
      )
    )
  )
  motion.rerender(true)

  expect(motion.result.current.has(turnKey)).toBe(false)
})
