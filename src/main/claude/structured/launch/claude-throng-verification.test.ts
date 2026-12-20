import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { claudeThrongVerification } from './claude-throng-verification'

it('limits repository commands to writable launches of the exact host-selected worktree', async () => {
  const root = resolve('worktrees', 'trusted')
  const env = {
    ORCA_THRONG_WORKTREE: root,
    ORCA_THRONG_HOOK: resolve('trusted tools', 'throng-stop.mjs'),
    ORCA_THRONG_NODE: process.execPath
  }

  expect((await claudeThrongVerification(root, env, false, {})).settings).toBeDefined()
  expect(await claudeThrongVerification(root, env, true, {})).toEqual({})
  expect(await claudeThrongVerification(`${root}-fork`, env, false, {})).toEqual({})
  expect(await claudeThrongVerification(resolve(root, 'nested-repo'), env, false, {})).toEqual({})
  await expect(
    claudeThrongVerification(root, { ...env, ORCA_THRONG_NODE: './node' }, false, {})
  ).rejects.toThrow('absolute paths')
  await expect(
    claudeThrongVerification(root, env, false, { extraArgs: { settings: './policy.json' } })
  ).rejects.toThrow('--settings')
})

it.runIf(process.platform === 'win32')(
  'recognizes another spelling of the same Windows directory',
  async () => {
    const cwd = process.cwd()
    const options = await claudeThrongVerification(
      cwd,
      {
        ORCA_THRONG_WORKTREE: cwd.toUpperCase(),
        ORCA_THRONG_HOOK: resolve('trusted tools', 'throng-stop.mjs'),
        ORCA_THRONG_NODE: process.execPath
      },
      false,
      {}
    )
    expect(options.settings).toBeDefined()
  }
)

it('rejects either Command settings form only for eligible launches', async () => {
  const cwd = process.cwd()
  const env = {
    ORCA_THRONG_WORKTREE: cwd,
    ORCA_THRONG_HOOK: resolve('trusted tools', 'throng-stop.mjs'),
    ORCA_THRONG_NODE: process.execPath
  }
  for (const prefixArgs of [['--settings', 'policy.json'], ['--settings=policy.json']]) {
    await expect(claudeThrongVerification(cwd, env, false, { prefixArgs })).rejects.toThrow(
      '--settings'
    )
    expect(await claudeThrongVerification(cwd, env, true, { prefixArgs })).toEqual({})
    expect(await claudeThrongVerification(cwd, {}, false, { prefixArgs })).toEqual({})
  }
  const args = { prefixArgs: ['--setting-sources=user'] }
  expect((await claudeThrongVerification(cwd, env, false, args)).settings).toBeDefined()
})
