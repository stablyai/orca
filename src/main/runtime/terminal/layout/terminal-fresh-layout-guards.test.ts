import { expect, it } from 'vitest'
import { TerminalFreshLayoutGuards } from './terminal-fresh-layout-guards'

it('retains overlapping holders and rejects late releases from an exited PTY generation', () => {
  const guards = new TerminalFreshLayoutGuards()
  const first = guards.acquire('pty-1')
  const second = guards.acquire('pty-1')
  const third = guards.acquire('pty-1')
  second()
  first()
  first()
  expect(guards.has('pty-1')).toBe(true)
  guards.clear('pty-1')
  const replacement = guards.acquire('pty-1')
  third()
  expect(guards.has('pty-1')).toBe(true)
  replacement()
  expect(guards.has('pty-1')).toBe(false)
})
