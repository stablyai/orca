import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { attachCommand } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-session.mjs'

describe('quibo-factory watch command', () => {
  // The worktree comes from engine data and is typed into a shell on the runner.
  it.skipIf(process.platform === 'win32')('passes a hostile folder path as one argument', () => {
    const worktree = "path:/a b/it's; $(echo pwned) `id`"
    const script = attachCommand(worktree).replace(/^env -i .*? orca /, "printf '%s\\n' ")
    expect(execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).split('\n')).toEqual([
      'terminal',
      'attach',
      '--worktree',
      worktree,
      '--banner',
      'Running on Mac mini',
      ''
    ])
  })
})
