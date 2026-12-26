// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { useBotCollapseAll } from './sidebar/use-bot-collapse-all'

it('preserves bot folds while compact hidden mode removes the bulk control', () => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { set: async () => {} } }
  })
  const entries = [
    { kind: 'bot' as const, id: 'local/a', home: { id: 'a' } },
    { kind: 'bot' as const, id: 'local/b', home: { id: 'b' } }
  ]
  const workspaces = [{ allWorkers: [{}] }, { allWorkers: [{}] }]
  const key = (id: string) => getLineageGroupKey(folderWorkspaceKey(id))
  useAppStore.setState({
    collapsedGroups: new Set([key('a')]),
    botSidebarView: {
      ...useAppStore.getState().botSidebarView,
      compactRows: true,
      hideBotChats: true
    }
  })
  const { result, rerender } = renderHook(
    ({ shown }) => useBotCollapseAll(shown, entries, workspaces),
    { initialProps: { shown: entries } }
  )
  expect(result.current).toBeNull()
  expect(useAppStore.getState().collapsedGroups.has(key('a'))).toBe(true)
  rerender({ shown: entries.slice(0, 1) })
  expect(result.current).toBeNull()
  expect(useAppStore.getState().collapsedGroups.has(key('a'))).toBe(true)
  rerender({ shown: entries })
  act(() =>
    useAppStore.setState({
      botSidebarView: { ...useAppStore.getState().botSidebarView, compactRows: false }
    })
  )
  rerender({ shown: entries })
  expect(result.current!.allCollapsed).toBe(false)
  act(() => result.current!.toggle())
  expect(useAppStore.getState().collapsedGroups.has(key('b'))).toBe(true)
})
