import { expect, it } from 'vitest'
import { mergeTerminalListWithKnownRecords } from './mobile-terminal-records'

it('keeps each split pane its session title when terminal.list repeats the tab name', () => {
  const listed = ['a', 'b', 'c'].map((handle) => ({
    handle,
    title: 'My split',
    isActive: handle === 'a'
  }))
  const sessionTabs = [
    {
      type: 'terminal' as const,
      id: 't::a',
      title: 'Fix git fetch maintenance lock',
      terminal: 'a',
      isActive: true
    },
    {
      type: 'terminal' as const,
      id: 't::b',
      title: 'Review PR #55199 CI failures',
      terminal: 'b',
      isActive: false
    },
    { type: 'terminal' as const, id: 't::c', title: 'pnpm dev', terminal: 'c', isActive: false }
  ]
  const orphan = { handle: 'orphan', title: 'zsh', isActive: false }
  const merged = mergeTerminalListWithKnownRecords([...listed, orphan], [], sessionTabs)
  expect(merged.map((terminal) => terminal.title)).toEqual([
    'Fix git fetch maintenance lock',
    'Review PR #55199 CI failures',
    'pnpm dev',
    'zsh'
  ])
})
