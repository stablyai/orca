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
  const invalid = await claudeThrongVerification(
    root,
    { ...env, ORCA_THRONG_NODE: './node' },
    false,
    {}
  )
  await expect(invalid.beforeSpawn?.(root, {})).rejects.toThrow('absolute paths')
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

it('preserves hook identity for reattach but rejects conflicting settings on a fresh spawn', async () => {
  const cwd = process.cwd()
  const env = {
    ORCA_THRONG_WORKTREE: cwd,
    ORCA_THRONG_HOOK: resolve('trusted tools', 'throng-stop.mjs'),
    ORCA_THRONG_NODE: process.execPath
  }
  const clean = await claudeThrongVerification(cwd, env, false, {
    prefixArgs: ['--setting-sources=user']
  })
  expect(clean.settings).toBeDefined()
  expect(clean.beforeSpawn).toBeUndefined()
  for (const args of [
    { prefixArgs: ['--settings', 'policy.json'] },
    { prefixArgs: ['--settings=policy.json'] },
    { extraArgs: { settings: 'policy.json' } }
  ]) {
    const launch = await claudeThrongVerification(cwd, env, false, args)
    expect(launch.settings).toEqual(clean.settings)
    await expect(launch.beforeSpawn?.(cwd, {})).rejects.toThrow('--settings')
    expect(await claudeThrongVerification(cwd, env, true, args)).toEqual({})
    expect(await claudeThrongVerification(cwd, {}, false, args)).toEqual({})
  }
})
