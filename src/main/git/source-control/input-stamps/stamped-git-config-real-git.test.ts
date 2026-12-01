import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  countConfigListSpawns,
  git,
  observeGit,
  settleWrites,
  registerGitConfigFixture
} from './stamped-git-config.test-fixture'
import { readStampedGitConfig } from './stamped-git-config'
import { readGitConfigEnvironment } from './stamped-git-config-environment'
import * as stamps from './worktree-diff-stamp'

const fixture = registerGitConfigFixture()

it('invalidates actual system config includes only where Git reads their descendants', async () => {
  const { root, repoA, repoB } = fixture()
  const system = join(root, 'system')
  const leaf = join(root, 'leaf')
  const conditional = '[includeIf "gitdir:**/a/.git"]\n\tpath = nested\n'
  await writeFile(system, `[status]\n\tshowUntrackedFiles = normal\n${conditional}`)
  await writeFile(join(root, 'nested'), '[include]\n\tpath = leaf\n')
  await writeFile(leaf, '[status]\n\tshowUntrackedFiles = all\n')
  vi.stubEnv('GIT_CONFIG_SYSTEM', system)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  settleWrites()

  await readStampedGitConfig(repoA, {})
  let a = await readStampedGitConfig(repoA, {})
  expect(a?.values.get('status.showuntrackedfiles')).toBe('all')
  expect(a?.files).toContain(leaf)
  await readStampedGitConfig(repoB, {})
  const b = await readStampedGitConfig(repoB, {})
  expect(b?.values.get('status.showuntrackedfiles')).toBe('normal')
  expect(b?.files).not.toContain(leaf)

  await writeFile(leaf, '[status]\n\tshowUntrackedFiles = no\n')
  settleWrites()
  a = await readStampedGitConfig(repoA, {})
  expect(a?.values.get('status.showuntrackedfiles')).toBe('no')
  expect(await readStampedGitConfig(repoB, {})).toBe(b)

  await writeFile(system, `[status]\n\tshowUntrackedFiles = all\n${conditional}`)
  settleWrites()
  expect((await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'no'
  )
  expect((await readStampedGitConfig(repoB, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'all'
  )
})

it('keeps real global conditional descendants and worktree includes out of discovery', async () => {
  const { root, repoA, repoB } = fixture()
  const globalLeaf = join(root, 'global-leaf')
  const worktreeLeaf = join(root, 'worktree-leaf')
  await writeFile(join(root, 'global'), '[includeIf "gitdir:**/a/.git"]\n\tpath = global-entry\n')
  await writeFile(join(root, 'global-entry'), '[include]\n\tpath = global-leaf\n')
  await writeFile(globalLeaf, '[feature]\n\tmanyFiles = true\n')
  await writeFile(worktreeLeaf, '[status]\n\tshowUntrackedFiles = all\n')
  git(repoA, 'config', 'extensions.worktreeConfig', 'true')
  git(repoA, 'config', '--worktree', '--add', 'include.path', worktreeLeaf.replaceAll('\\', '/'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  // Keep discovery enabled in Orca while the real Git child ignores the machine system config.
  observeGit()
  settleWrites()

  const a = await readStampedGitConfig(repoA, {})
  expect(a?.values.get('feature.manyfiles')).toBe('true')
  expect(a?.values.get('status.showuntrackedfiles')).toBe('all')
  expect(a?.files).toEqual(expect.arrayContaining([globalLeaf, worktreeLeaf]))
  const b = await readStampedGitConfig(repoB, {})
  expect(b).not.toBeNull()
  expect(b?.files).not.toContain(globalLeaf)
  expect(b?.files).not.toContain(worktreeLeaf)
})

it('does not cache attributes from an environment that changed during shared reuse', async () => {
  const { root, repoA } = fixture()
  const linked = join(root, 'linked')
  git(repoA, 'worktree', 'add', '--quiet', '--detach', linked)
  git(repoA, 'config', 'core.attributesFile', '~/fixture-attributes')
  settleWrites()
  const environment = readGitConfigEnvironment(repoA, process.env, process.platform)
  expect(environment?.allowRepoSharing).toBe(true)
  expect(readGitConfigEnvironment(linked, process.env, process.platform)?.key).toBe(
    environment?.key
  )
  const countSpawns = countConfigListSpawns()
  const expected = join(root, 'fixture-attributes')
  expect((await readStampedGitConfig(repoA, {}))?.attributeFiles).toContain(expected)
  expect(countSpawns()).toBe(1)

  const { promise: stampStarted, resolve: markStarted } = Promise.withResolvers<void>()
  const { promise: resumeStamp, resolve: resume } = Promise.withResolvers<void>()
  const realStamp = stamps.readHostFilesStamp
  vi.spyOn(stamps, 'readHostFilesStamp').mockImplementationOnce(async (files) => {
    markStarted()
    await resumeStamp
    return realStamp(files)
  })
  const read = readStampedGitConfig(linked, {})
  await stampStarted
  vi.stubEnv('HOME', join(root, 'different-home'))
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'different-xdg'))
  resume()
  expect(await read).toBeNull()
  expect(countSpawns()).toBe(1)
  // Keep the alternate home through completion to exercise rejection before the restored read.
  vi.stubEnv('HOME', root)
  vi.stubEnv('XDG_CONFIG_HOME', root)
  expect((await readStampedGitConfig(linked, {}))?.attributeFiles).toContain(expected)
  expect(countSpawns()).toBe(1)
})
