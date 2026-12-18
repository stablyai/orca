import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveBranchSnapshotIdentity } from './branch-ref-snapshot-identity'
import { BranchSnapshotIdentityChanged, BranchSnapshotOwners } from './branch-ref-snapshot-owners'
import { readBranchRefSnapshot } from './branch-ref-snapshot-read'
import { searchBranchRefSnapshot } from './branch-ref-snapshot'

function init(path: string, branch: string): void {
  execFileSync('git', ['init', '-b', branch, path], { stdio: 'ignore' })
  execFileSync(
    'git',
    [
      '-C',
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '--no-gpg-sign',
      '--allow-empty',
      '-m',
      'seed'
    ],
    { stdio: 'ignore' }
  )
}

async function memberIdentity(path: string) {
  const identity = await resolveBranchSnapshotIdentity(path, { requireCheckoutRoot: true })
  if (!identity) {
    throw new Error('Missing member checkout')
  }
  return identity
}

it('never returns enclosing branches after a nested member loses its own checkout', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-member-root-'))
  const child = join(parent, 'child')
  const search = () => searchBranchRefSnapshot(child, '', 10, { requireCheckoutRoot: true })
  try {
    init(parent, 'parent-only')
    init(child, 'child-only')
    expect((await search()).map((ref) => ref.refName)).toEqual(['refs/heads/child-only'])

    const before = await memberIdentity(child)
    await rm(join(child, '.git'), { recursive: true })
    await expect(readBranchRefSnapshot(before.cwd, before.git, () => {})).rejects.toThrow()
    expect((await searchBranchRefSnapshot(child, '', 10)).map((ref) => ref.refName)).toEqual([
      'refs/heads/parent-only'
    ])
    await expect(search()).rejects.toThrow()
    await mkdir(join(child, '.git'))
    await expect(search()).rejects.toThrow()
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

it('checks Git ownership even for cached branches of a linked member checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-member-owner-'))
  const member = join(root, 'linked member')
  const search = () => searchBranchRefSnapshot(member, '', 10, { requireCheckoutRoot: true })
  try {
    init(root, 'main')
    execFileSync('git', ['-C', root, 'worktree', 'add', '-b', 'feature', member], {
      stdio: 'ignore'
    })
    expect((await search()).map((ref) => ref.refName)).toContain('refs/heads/feature')

    const before = await memberIdentity(member)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty-config'))
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    await expect(search()).rejects.toThrow()
    // Admission happened before the ownership change. The ref reader itself must also refuse.
    await expect(readBranchRefSnapshot(before.cwd, before.git, () => {})).rejects.toThrow()
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('does not let inherited Git paths veto or redirect a member lookup', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-member-env-'))
  const child = join(parent, 'child')
  try {
    init(parent, 'parent-only')
    init(child, 'child-only')
    vi.stubEnv('GIT_DIR', join(parent, '.git'))
    vi.stubEnv('GIT_COMMON_DIR', join(parent, '.git'))
    vi.stubEnv('GIT_WORK_TREE', parent)
    const refs = await searchBranchRefSnapshot(child, '', 10, { requireCheckoutRoot: true })
    expect(refs.map((ref) => ref.refName)).toEqual(['refs/heads/child-only'])
  } finally {
    vi.unstubAllEnvs()
    await rm(parent, { recursive: true, force: true })
  }
})

it('keeps a member read on the admitted checkout when a link switches to a non-repo', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-member-link-'))
  const original = join(root, 'original')
  const target = join(root, 'parent', 'child')
  const link = join(root, 'member')
  try {
    init(original, 'member-only')
    init(join(root, 'parent'), 'parent-only')
    await mkdir(target)
    await symlink(original, link, 'junction')
    const admitted = await memberIdentity(link)
    await unlink(link)
    await symlink(target, link, 'junction')
    const refs: string[] = []
    await readBranchRefSnapshot(admitted.cwd, admitted.git, (ref) => {
      refs.push(ref.refName)
    })
    expect(refs).toEqual(['refs/heads/member-only'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects a snapshot if the checkout marker was swapped and put back during capture', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-member-swap-'))
  const member = join(root, 'member')
  const other = join(root, 'other')
  const owners = new BranchSnapshotOwners({ subscribe: () => () => {} })
  try {
    init(member, 'original')
    init(other, 'replacement')
    const admitted = await memberIdentity(member)
    const marker = join(member, '.git')
    await rename(marker, join(root, 'saved'))
    await rename(join(other, '.git'), marker)
    await readBranchRefSnapshot(admitted.cwd, admitted.git, () => {})
    await rename(marker, join(other, '.git'))
    await rename(join(root, 'saved'), marker)
    await expect(owners.validate(admitted)).rejects.toBeInstanceOf(BranchSnapshotIdentityChanged)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reports a path-list separator in the native checkout parent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-member-path-'))
  const member = join(root, `project${delimiter}name`, 'member')
  try {
    init(member, 'original')
    await expect(
      searchBranchRefSnapshot(member, '', 10, { requireCheckoutRoot: true })
    ).rejects.toThrow(/path-list separator/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
