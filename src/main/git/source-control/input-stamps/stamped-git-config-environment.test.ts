import { expect, it } from 'vitest'
import { readGitConfigEnvironment } from './stamped-git-config-environment'

const cwdA = String.raw`C:\repos\a`
const cwdB = String.raw`D:\repos\b`
const windowsEnv = {
  HOME: String.raw`C:\Users\git-fixture`,
  Path: String.raw`;"C:\Program Files\Git; Tools\cmd";;D:\Tools\Git\cmd;`,
  PATHEXT: '.COM;.EXE;.BAT;.CMD'
}

it('keeps file-backed config when the command-line config count is zero', () => {
  const baseline = readGitConfigEnvironment(cwdA, windowsEnv, 'win32')
  expect(baseline).not.toBeNull()
  expect(readGitConfigEnvironment(cwdA, { ...windowsEnv, GIT_CONFIG_COUNT: '0' }, 'win32')).toEqual(
    baseline
  )
  for (const GIT_CONFIG_COUNT of ['1', 'invalid']) {
    expect(readGitConfigEnvironment(cwdA, { ...windowsEnv, GIT_CONFIG_COUNT }, 'win32')).toBeNull()
  }
})

it('partitions default Windows executable lookup by checkout even with a fully qualified PATH', () => {
  const a = readGitConfigEnvironment(cwdA, windowsEnv, 'win32')
  const b = readGitConfigEnvironment(cwdB, windowsEnv, 'win32')
  expect(a?.allowRepoSharing).toBe(false)
  expect(b?.allowRepoSharing).toBe(false)
  expect(a?.executableKey).not.toBe(b?.executableKey)
  expect(a?.key).not.toBe(b?.key)
})

it('permits stable Windows lookup with cwd lookup disabled, quoted paths and empty separators', () => {
  const env = { ...windowsEnv, NoDefaultCurrentDirectoryInExePath: '1' }
  const stableA = readGitConfigEnvironment(cwdA, env, 'win32')
  const stableB = readGitConfigEnvironment(cwdB, env, 'win32')
  expect(stableA?.allowRepoSharing).toBe(true)
  expect(stableB?.key).toBe(stableA?.key)
  for (const Path of [
    `${windowsEnv.Path}""`,
    String.raw`C:\Git\cmd;'D:\Tools\Git\cmd'`,
    String.raw`C:\Git\cmd;'D:\Tools\Git\cmd;relative'`,
    String.raw`C:\bin;\git\bin`,
    String.raw`"C:\Git\cmd`,
    String.raw`C:\Git\cmd;D:tools`
  ]) {
    const scoped = { ...env, Path }
    expect(readGitConfigEnvironment(cwdA, scoped, 'win32')?.allowRepoSharing).toBe(false)
    expect(readGitConfigEnvironment(cwdA, scoped, 'win32')?.key).not.toBe(
      readGitConfigEnvironment(cwdB, scoped, 'win32')?.key
    )
  }
})

it('resolves root-relative Git overrides on each checkout drive without sharing', () => {
  const env = {
    ...windowsEnv,
    NoDefaultCurrentDirectoryInExePath: '1',
    GIT_CONFIG_SYSTEM: String.raw`\Git\system`,
    GIT_CONFIG_GLOBAL: '/Git/global'
  }
  const a = readGitConfigEnvironment(cwdA, env, 'win32')
  const b = readGitConfigEnvironment(cwdB, env, 'win32')
  expect(a?.allowRepoSharing).toBe(false)
  expect(b?.allowRepoSharing).toBe(false)
  expect(a?.discoverSystemFiles).toBe(false)
  expect(a?.key).not.toBe(b?.key)
  expect(a?.systemFiles).toEqual([String.raw`C:\Git\system`])
  expect(b?.systemFiles).toEqual([String.raw`D:\Git\system`])
  expect(a?.globalFiles).toEqual([String.raw`C:\Git\global`])
  expect(b?.globalFiles).toEqual([String.raw`D:\Git\global`])
})
