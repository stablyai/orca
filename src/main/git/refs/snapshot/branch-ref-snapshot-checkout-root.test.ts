import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveBranchSnapshotIdentity } from './branch-ref-snapshot-identity'
import { BranchSnapshotIdentityChanged, BranchSnapshotOwners } from './branch-ref-snapshot-owners'
import { readBranchRefSnapshot, readBranchRemoteNames } from './branch-ref-snapshot-read'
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

it.skipIf(process.platform === 'win32')(
  'reads a linked checkout with a newline in its administrative paths',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-member-path-'))
    try {
      const source = join(root, 'with\nnewline', 'repo')
      const member = join(root, 'member')
      init(source, 'main')
      execFileSync('git', ['-C', source, 'worktree', 'add', '-q', '-b', 'topic', member])
      const refs = await searchBranchRefSnapshot(member, '', 10, { requireCheckoutRoot: true })
      expect(refs.map((ref) => ref.refName).sort()).toEqual(['refs/heads/main', 'refs/heads/topic'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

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

it.each(['.git', 'ancestor', 'ancestor with sibling activity', 'gitfile link'] as const)(
  'rejects refs when the %s was swapped and restored during capture',
  async (part) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-member-swap-'))
    const original = join(root, 'original')
    const replacement = join(root, 'replacement')
    const saved = join(root, 'saved')
    const owners = new BranchSnapshotOwners({ subscribe: () => () => {} })
    try {
      init(join(original, 'repo'), 'original')
      init(join(replacement, 'repo'), 'replacement')
      let member = join(original, 'repo')
      let from = original
      let to = replacement
      if (part === '.git') {
        from = join(original, 'repo', '.git')
        to = join(replacement, 'repo', '.git')
      } else if (part === 'gitfile link') {
        member = join(root, 'member')
        await mkdir(member)
        from = join(root, 'metadata')
        to = join(root, 'other')
        await symlink(original, from, 'junction')
        await symlink(replacement, to, 'junction')
        await writeFile(join(member, '.git'), `gitdir: ${join(from, 'repo', '.git')}\n`)
      }
      const admitted = await memberIdentity(member)
      await rename(from, saved)
      await rename(to, from)
      const { snapshot } = await readBranchRefSnapshot(admitted.cwd, admitted.git, () => {})
      await rename(from, to)
      await rename(saved, from)
      if (part === 'ancestor with sibling activity') {
        await writeFile(join(original, 'unrelated'), '')
      }
      expect(snapshot?.refs.map((ref) => ref.refName)).toEqual(['refs/heads/replacement'])
      await expect(owners.validate(admitted, undefined, snapshot)).rejects.toBeInstanceOf(
        BranchSnapshotIdentityChanged
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'accepts unrelated file creation at the checkout root',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-member-file-'))
    const member = join(root, 'repo')
    try {
      init(member, 'original')
      const admitted = await memberIdentity(member)
      const { snapshot } = await readBranchRefSnapshot(admitted.cwd, admitted.git, () => {})
      await writeFile(join(member, 'unrelated.txt'), '')
      const owners = new BranchSnapshotOwners({ subscribe: () => () => {} })
      await expect(owners.validate(admitted, undefined, snapshot)).resolves.toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.each(['self', 'absent'])(
  'rejects transient commondir redirects when the original pointer is %s',
  async (pointerState) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-member-common-'))
    try {
      const member = join(root, 'member')
      const other = join(root, 'other')
      init(member, 'original')
      init(other, 'replacement')
      execFileSync('git', ['-C', other, 'remote', 'add', 'other', 'https://example.invalid'])
      const pointer = join(member, '.git', 'commondir')
      if (pointerState === 'self') {
        await writeFile(pointer, '.\n')
      }
      const admitted = await memberIdentity(member)
      await writeFile(pointer, `${join(other, '.git')}\n`)
      const { snapshot } = await readBranchRefSnapshot(admitted.cwd, admitted.git, () => {})
      const remotes = await readBranchRemoteNames(admitted.cwd, admitted.git)
      await (pointerState === 'self' ? writeFile(pointer, '.\n') : unlink(pointer))
      expect(snapshot?.refs.map((ref) => ref.refName)).toEqual(['refs/heads/replacement'])
      expect(remotes).toEqual(['other'])
      const owners = new BranchSnapshotOwners({ subscribe: () => () => {} })
      for (const captured of [snapshot, remotes]) {
        await expect(owners.validate(admitted, undefined, captured)).rejects.toBeInstanceOf(
          BranchSnapshotIdentityChanged
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('retires the cached owner when a checkout disappears during validation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-member-missing-'))
  try {
    const member = join(root, 'repo')
    init(member, 'feature')
    const admitted = await memberIdentity(member)
    const owners = new BranchSnapshotOwners({ subscribe: () => () => {} })
    const owner = owners.owner(admitted)!
    await rename(member, join(root, 'moved'))
    await expect(owners.validate(admitted, owner)).rejects.toBeInstanceOf(
      BranchSnapshotIdentityChanged
    )
    expect(owner.disposed).toBe(true)
    expect(owners.owner(admitted)).not.toBe(owner)
    owners.reset()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['adjacent ancestors', 'index update'])(
  'retains the same checkout during unrelated activity in %s',
  async (activity) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-member-activity-'))
    const member = join(root, 'parent', 'repo')
    try {
      init(member, 'original')
      const admitted = await memberIdentity(member)
      const { snapshot } = await readBranchRefSnapshot(admitted.cwd, admitted.git, () => {})
      const remotes = await readBranchRemoteNames(admitted.cwd, admitted.git)
      if (activity === 'index update') {
        execFileSync('git', ['-C', member, 'read-tree', 'HEAD'])
      } else {
        await writeFile(join(root, 'file'), '')
        await writeFile(join(root, 'parent', 'file'), '')
      }
      const owners = new BranchSnapshotOwners({ subscribe: () => () => {} })
      await expect(owners.validate(admitted, undefined, snapshot)).resolves.toBeUndefined()
      await expect(owners.validate(admitted, undefined, remotes)).resolves.toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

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
