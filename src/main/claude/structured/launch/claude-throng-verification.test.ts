import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { claudeThrongVerification } from './claude-throng-verification'

it('limits repository commands to writable launches of the exact host-selected worktree', () => {
  const root = resolve('worktrees', 'trusted')
  const env = {
    ORCA_THRONG_WORKTREE: root,
    ORCA_THRONG_HOOK: resolve('trusted tools', 'throng-stop.mjs'),
    ORCA_THRONG_NODE: process.execPath
  }

  expect(claudeThrongVerification(root, env, false, {}).settings).toBeDefined()
  expect(claudeThrongVerification(root, env, true, {})).toEqual({})
  expect(claudeThrongVerification(`${root}-fork`, env, false, {})).toEqual({})
  expect(claudeThrongVerification(resolve(root, 'nested-repo'), env, false, {})).toEqual({})
  expect(() =>
    claudeThrongVerification(root, { ...env, ORCA_THRONG_NODE: './node' }, false, {})
  ).toThrow('absolute paths')
  expect(() => claudeThrongVerification(root, env, false, { settings: './policy.json' })).toThrow(
    '--settings'
  )
})
