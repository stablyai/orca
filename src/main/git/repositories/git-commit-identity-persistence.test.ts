import { runProcess } from '@orca/process-host'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  readGitCommitIdentity,
  type GitCommitIdentityRunner
} from '../../../shared/git/identity/repo-commit-identity'
import { writeGitCommitIdentity } from './git-commit-identity-persistence'

const tempDirectories: string[] = []

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('saves project identity in shared Git config across worktrees and restores inheritance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-identity-'))
  tempDirectories.push(root)
  const project = join(root, 'project')
  const otherProject = join(root, 'other-project')
  const worktree = join(root, 'worktree')
  mkdirSync(project)
  mkdirSync(otherProject)

  const globalConfig = join(root, 'global.gitconfig')
  const includedConfig = join(root, 'included.gitconfig')
  writeFileSync(globalConfig, '[user]\n\tname = Global User\n\temail = global@localhost\n')
  writeFileSync(includedConfig, '[user]\n\tname = Included User\n')
  const gitEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  )
  gitEnvironment.GIT_CONFIG_GLOBAL = globalConfig
  gitEnvironment.GIT_CONFIG_NOSYSTEM = '1'

  const runGit =
    (cwd: string): GitCommitIdentityRunner =>
    async (args) => {
      const result = await runProcess({ program: 'git', args, cwd, env: gitEnvironment })
      if (result.code !== 0) {
        throw Object.assign(new Error(result.stderr), { code: result.code, stderr: result.stderr })
      }
      return result
    }
  const projectGit = runGit(project)
  const otherGit = runGit(otherProject)
  await projectGit(['init', '-q'])
  await otherGit(['init', '-q'])
  await projectGit(['config', '--local', 'include.path', includedConfig])

  expect(await readGitCommitIdentity(projectGit)).toEqual({
    local: { name: null, email: null },
    effective: { name: 'Included User', email: 'global@localhost' }
  })
  await projectGit(['config', '--local', 'user.name', 'Legacy User'])
  expect(await readGitCommitIdentity(projectGit)).toEqual({
    local: { name: 'Legacy User', email: null },
    effective: { name: 'Legacy User', email: 'global@localhost' }
  })
  await writeGitCommitIdentity(projectGit, project, undefined, {
    name: 'Project User',
    email: 'project@localhost'
  })
  const openedIdentity = (await readGitCommitIdentity(projectGit)).local
  await projectGit(['config', '--local', 'user.name', 'Terminal User'])
  const staleEdit = await writeGitCommitIdentity(
    projectGit,
    project,
    undefined,
    { name: 'Project User', email: 'stale-edit@localhost' },
    undefined,
    openedIdentity
  )
  expect(staleEdit).toEqual({ status: 'conflict' })
  expect(await readGitCommitIdentity(projectGit)).toMatchObject({
    local: { name: 'Terminal User', email: 'project@localhost' }
  })
  // Clearing both fields is also a write and must not overwrite the external change on a stale draft.
  const staleClear = await writeGitCommitIdentity(
    projectGit,
    project,
    undefined,
    null,
    undefined,
    openedIdentity
  )
  expect(staleClear).toEqual({ status: 'conflict' })
  expect((await readGitCommitIdentity(projectGit)).local).toEqual({
    name: 'Terminal User',
    email: 'project@localhost'
  })
  const freshExpected = (await readGitCommitIdentity(projectGit)).local
  const freshEdit = await writeGitCommitIdentity(
    projectGit,
    project,
    undefined,
    { name: 'Project User', email: 'project@localhost' },
    undefined,
    freshExpected
  )
  expect(freshEdit.status).toBe('saved')
  expect(freshEdit.status === 'saved' && freshEdit.identity.local).toEqual({
    name: 'Project User',
    email: 'project@localhost'
  })
  expect(existsSync(`${join(project, '.git', 'config')}.lock`)).toBe(false)
  await projectGit(['commit', '--allow-empty', '-m', 'initial'])
  await projectGit(['worktree', 'add', '--detach', worktree])

  const worktreeGit = runGit(worktree)
  expect(await readGitCommitIdentity(worktreeGit)).toEqual({
    local: { name: 'Project User', email: 'project@localhost' },
    effective: { name: 'Project User', email: 'project@localhost' }
  })
  await worktreeGit(['commit', '--allow-empty', '-m', 'identity check'])
  const { stdout: commitIdentity } = await worktreeGit([
    'log',
    '-1',
    '--format=%an%x00%ae%x00%cn%x00%ce'
  ])
  expect(commitIdentity.trimEnd().split('\0')).toEqual([
    'Project User',
    'project@localhost',
    'Project User',
    'project@localhost'
  ])
  await projectGit(['config', '--local', 'extensions.worktreeConfig', 'true'])
  await worktreeGit(['config', '--worktree', 'user.name', 'Worktree User'])
  expect(await readGitCommitIdentity(worktreeGit)).toEqual({
    local: { name: 'Project User', email: 'project@localhost' },
    effective: { name: 'Worktree User', email: 'project@localhost' }
  })
  await worktreeGit(['config', '--worktree', '--unset-all', 'user.name'])
  expect(await readGitCommitIdentity(otherGit)).toEqual({
    local: { name: null, email: null },
    effective: { name: 'Global User', email: 'global@localhost' }
  })

  const configPath = join(project, '.git', 'config')
  const originalConfig = readFileSync(configPath)
  await expect(
    writeGitCommitIdentity(projectGit, project, undefined, {
      name: 'Injected\n[user]',
      email: 'injected@localhost'
    })
  ).rejects.toMatchObject({ code: 'git_commit_identity_invalid_input' })
  expect(readFileSync(configPath)).toEqual(originalConfig)
  const failAfterName: GitCommitIdentityRunner = async (args) => {
    if (args.includes('--file') && args.includes('user.email')) {
      throw new Error('injected second-field failure')
    }
    return worktreeGit(args)
  }
  await expect(
    writeGitCommitIdentity(failAfterName, worktree, undefined, {
      name: 'Interrupted User',
      email: 'interrupted@localhost'
    })
  ).rejects.toThrow('injected second-field failure')
  expect(readFileSync(configPath)).toEqual(originalConfig)
  expect(existsSync(`${configPath}.lock`)).toBe(false)
  await expect(
    writeGitCommitIdentity(
      worktreeGit,
      worktree,
      undefined,
      { name: 'Moved User', email: 'moved@localhost' },
      () => {
        throw new Error('project move started')
      }
    )
  ).rejects.toThrow('project move started')
  expect(readFileSync(configPath)).toEqual(originalConfig)
  expect(existsSync(`${configPath}.lock`)).toBe(false)

  const competingIdentities = [
    { name: 'Main Worktree', email: 'main@localhost' },
    { name: 'Linked Worktree', email: 'linked@localhost' }
  ] as const
  const competingWrites = await Promise.allSettled([
    writeGitCommitIdentity(projectGit, project, undefined, competingIdentities[0]),
    writeGitCommitIdentity(worktreeGit, worktree, undefined, competingIdentities[1])
  ])
  for (const write of competingWrites) {
    if (write.status === 'rejected') {
      throw write.reason
    }
  }
  const concurrentResult = await readGitCommitIdentity(projectGit)
  expect(competingIdentities).toContainEqual(concurrentResult.local)
  expect(concurrentResult.effective).toEqual(concurrentResult.local)

  await writeGitCommitIdentity(worktreeGit, worktree, undefined, null)
  expect(await readGitCommitIdentity(projectGit)).toEqual({
    local: { name: null, email: null },
    effective: { name: 'Included User', email: 'global@localhost' }
  })
  expect(await writeGitCommitIdentity(worktreeGit, worktree, undefined, null)).toEqual({
    status: 'saved',
    identity: {
      local: { name: null, email: null },
      effective: { name: 'Included User', email: 'global@localhost' }
    }
  })

  const symlinkTarget = join(root, 'linked-config')
  renameSync(configPath, symlinkTarget)
  if (process.platform !== 'win32') {
    chmodSync(symlinkTarget, 0o600)
  }
  try {
    symlinkSync(symlinkTarget, configPath, 'file')
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    if (code === 'EPERM' || code === 'EACCES') {
      return
    }
    throw error
  }
  await writeGitCommitIdentity(projectGit, project, undefined, {
    name: 'Linked Config User',
    email: 'linked-config@localhost'
  })
  expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
  expect(readFileSync(symlinkTarget, 'utf8')).toContain('Linked Config User')
  if (process.platform !== 'win32') {
    expect(statSync(symlinkTarget).mode & 0o777).toBe(0o600)
  }
  expect((await readGitCommitIdentity(worktreeGit)).local).toEqual({
    name: 'Linked Config User',
    email: 'linked-config@localhost'
  })
})

it('rejects a stale expected pair and distinguishes null from empty string', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-identity-cas-'))
  tempDirectories.push(root)
  const project = join(root, 'project')
  mkdirSync(project)
  const gitEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  )
  gitEnvironment.GIT_CONFIG_NOSYSTEM = '1'
  const runGit: GitCommitIdentityRunner = async (args) => {
    const result = await runProcess({ program: 'git', args, cwd: project, env: gitEnvironment })
    if (result.code !== 0) {
      throw Object.assign(new Error(result.stderr), { code: result.code, stderr: result.stderr })
    }
    return result
  }
  await runGit(['init', '-q'])

  // Empty string is a real local value, not an absent key; a null expected pair must not match it.
  await runGit(['config', '--local', 'user.name', ''])
  await runGit(['config', '--local', 'user.email', ''])
  expect((await readGitCommitIdentity(runGit)).local).toEqual({ name: '', email: '' })
  const nullExpected = { name: null, email: null }
  const nullVsEmpty = await writeGitCommitIdentity(
    runGit,
    project,
    undefined,
    { name: 'Filled', email: 'filled@localhost' },
    undefined,
    nullExpected
  )
  expect(nullVsEmpty).toEqual({ status: 'conflict' })
  expect((await readGitCommitIdentity(runGit)).local).toEqual({ name: '', email: '' })

  const emptyExpected = (await readGitCommitIdentity(runGit)).local
  const filled = await writeGitCommitIdentity(
    runGit,
    project,
    undefined,
    { name: 'Filled', email: 'filled@localhost' },
    undefined,
    emptyExpected
  )
  expect(filled.status).toBe('saved')
  // The acknowledged pair is the pair this transaction wrote, not a raced post-rename read.
  expect(filled.status === 'saved' && filled.identity.local).toEqual({
    name: 'Filled',
    email: 'filled@localhost'
  })

  const savedExpected = (await readGitCommitIdentity(runGit)).local
  await runGit(['config', '--local', 'user.name', 'Terminal User'])
  const stale = await writeGitCommitIdentity(
    runGit,
    project,
    undefined,
    null,
    undefined,
    savedExpected
  )
  expect(stale).toEqual({ status: 'conflict' })
  expect((await readGitCommitIdentity(runGit)).local).toEqual({
    name: 'Terminal User',
    email: 'filled@localhost'
  })

  await runGit(['config', '--local', '--unset-all', 'user.name'])
  await runGit(['config', '--local', '--unset-all', 'user.email'])
  const configPath = join(project, '.git', 'config')
  appendFileSync(configPath, '\n[user]\n\tname\n')
  const configWithValuelessName = readFileSync(configPath)
  await expect(readGitCommitIdentity(runGit)).rejects.toMatchObject({
    code: 'git_commit_identity_config_value_missing',
    data: { key: 'user.name' }
  })
  await expect(
    writeGitCommitIdentity(
      runGit,
      project,
      undefined,
      { name: 'New User', email: 'new@localhost' },
      undefined,
      { name: null, email: null }
    )
  ).rejects.toThrow(/user.name/)
  expect(readFileSync(configPath)).toEqual(configWithValuelessName)
  expect(existsSync(`${configPath}.lock`)).toBe(false)
})
