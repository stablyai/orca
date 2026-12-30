import { expect, it } from 'vitest'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { createPlainThreadHomesSelector } from './plain-thread-homes'

// Any terminal's title change would otherwise re-read the tabs of every thread in the list.
it.each([100, 1000])('reads only the changed one of %i threads per terminal write', (count) => {
  let reads = 0
  const ids = Array.from({ length: count }, (_, i) => `folder:${i}`)
  const homes = ids.map((id) => makeWorktree({ id, repoId: 'home' }))
  const terminal = (id: string, extra: Partial<TerminalTab> = {}) => [
    makeTab({ id: `t-${id}`, worktreeId: id, ...extra })
  ]
  const unifiedTabsByWorktree = Object.fromEntries(
    ids.map((id) => {
      const tab = makeUnifiedTab({
        id: `t-${id}`,
        entityId: `t-${id}`,
        worktreeId: id,
        groupId: 'g'
      })
      Object.defineProperty(tab, 'contentType', { get: () => (reads++, 'terminal') })
      return [id, [tab]]
    })
  )
  let tabsByWorktree = Object.fromEntries([...ids, 'repo::other'].map((id) => [id, terminal(id)]))
  const write = (id: string, extra: Partial<TerminalTab>): void => {
    tabsByWorktree = replaceTabBuckets(tabsByWorktree, [[id, terminal(id, extra)]])
  }
  const select = createPlainThreadHomesSelector(homes)
  const read = () => select({ folderWorkspaces: [], unifiedTabsByWorktree, tabsByWorktree })
  const all = read()
  expect(all).toHaveLength(count)

  reads = 0
  for (let title = 0; title < 20; title++) {
    write('repo::other', { title: `${title}` })
    expect(read()).toBe(all)
  }
  expect(reads).toBe(0)
  write('folder:3', { title: 'x' })
  expect(read()).toBe(all)
  expect(reads).toBeLessThanOrEqual(2)

  write('folder:3', { launchAgent: 'codex' })
  expect(read()).toEqual(homes.filter(({ id }) => id !== 'folder:3'))
  write('folder:3', {})
  expect(read()).toEqual(homes)
})
