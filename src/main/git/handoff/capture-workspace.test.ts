import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import * as gitRunner from '../command-runner/git-exec-file'
import { withCapturedWorkspace, type CapturedWorkspace } from './capture-workspace'

installRealWorkerThreadChildProcesses()

const exec = promisify(execFile)
const fixtures: string[] = []
const realGitRunner = gitRunner.gitExecFileAsync

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of fixtures.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Buffer> {
  return (
    await exec('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      encoding: 'buffer',
      timeout: 15_000,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_ALLOW_PROTOCOL: '',
        GIT_AUTHOR_NAME: 'Capture Test',
        GIT_AUTHOR_EMAIL: 'capture@example.invalid',
        GIT_COMMITTER_NAME: 'Capture Test',
        GIT_COMMITTER_EMAIL: 'capture@example.invalid',
        ...env
      }
    })
  ).stdout
}

async function fixture(linked = false) {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'orca-capture-test-'))
  fixtures.push(dir)
  const main = path.join(dir, 'main')
  const scratchRoot = path.join(dir, 'scratch')
  const globalConfig = path.join(dir, 'global.config')
  const globalIgnore = path.join(dir, 'global.ignore')
  const base = {
    '.gitignore': '.env\nnode_modules/\nignored-after-rm\n',
    'layer.txt': 'head\n',
    'staged-only': 'original\n',
    'staged-delete': 'removed from both trees\n',
    'unstaged-delete': 'still in index\n',
    'stage-then-delete': 'head version\n',
    recreated: 'head only\n',
    'ignored-after-rm': 'tracked at HEAD\n',
    'run.sh': '#!/bin/sh\n'
  }
  await mkdir(main)
  await mkdir(scratchRoot, { mode: 0o700 })
  await writeFile(globalIgnore, 'global-ignored\n')
  await git(dir, ['config', '--file', globalConfig, 'core.excludesFile', globalIgnore])
  vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_SYSTEM', '/dev/null')
  vi.stubEnv('GIT_CONFIG_PARAMETERS', undefined)
  vi.stubEnv('GIT_CONFIG_COUNT', undefined)
  vi.stubEnv('GIT_CONFIG', undefined)
  vi.stubEnv('GIT_ATTR_SOURCE', undefined)
  await git(main, ['-c', 'init.defaultBranch=main', 'init', '--template='])
  await git(main, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  await git(main, ['config', 'core.fileMode', 'true'])
  for (const [name, bytes] of Object.entries(base)) {
    await writeFile(path.join(main, name), bytes, { mode: 0o644 })
  }
  await git(main, ['add', '-f', '--', ...Object.keys(base)])
  await git(main, ['commit', '-m', 'base'])
  await mkdir(path.join(main, '.git', 'info'), { recursive: true })
  await writeFile(path.join(main, '.git', 'info', 'exclude'), 'repo-ignored\n')
  const root = linked ? path.join(dir, 'linked') : main
  if (linked) {
    await git(main, ['worktree', 'add', '-b', 'linked', root])
  }
  return { root, scratchRoot, main }
}

async function snapshot(dir: string, prefix = ''): Promise<unknown[]> {
  const result: unknown[] = []
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name)
    const info = await lstat(file)
    const value = info.isDirectory()
      ? await snapshot(file, path.posix.join(prefix, name))
      : info.isSymbolicLink()
        ? await readlink(file)
        : await readFile(file)
    result.push([path.posix.join(prefix, name), info.mode, info.ino, value])
  }
  return result
}

function readCapture(capture: CapturedWorkspace, args: string[]): Promise<Buffer> {
  return git(capture.privateGitDir, args, capture.objectReadEnv)
}

async function treeModes(capture: CapturedWorkspace, tree: string) {
  const output = await readCapture(capture, ['ls-tree', '-rz', tree])
  return Object.fromEntries(
    output
      .toString('utf8')
      .split('\0')
      .slice(0, -1)
      .map((line) => {
        const [header, name] = line.split('\t')
        return [name!, header!.slice(0, 6)]
      })
  )
}

describe.skipIf(process.platform !== 'darwin')('withCapturedWorkspace (real Git)', () => {
  it.each([false, true])(
    'preserves staged and disk layers in a linked=%s checkout',
    async (linked) => {
      const { root, scratchRoot, main } = await fixture(linked)
      const put = (name: string, bytes: string | Buffer) => writeFile(path.join(root, name), bytes)
      const binary = Buffer.from([0, 255, 0, 10, 13])
      await put('layer.txt', 'index\n')
      await put('staged-only', 'staged\n')
      await put('stage-then-delete', 'new staged contents\n')
      await git(root, ['add', '--', 'layer.txt', 'staged-only', 'stage-then-delete'])
      await git(root, ['rm', '--', 'staged-delete', 'recreated', 'ignored-after-rm'])
      await put('layer.txt', 'disk\r\n')
      await put('recreated', 'untracked replacement\n')
      await put('ignored-after-rm', 'ignored replacement\n')
      await rm(path.join(root, 'unstaged-delete'))
      await rm(path.join(root, 'stage-then-delete'))
      await chmod(path.join(root, 'run.sh'), 0o755)
      await mkdir(path.join(root, 'untracked dir'))
      await mkdir(path.join(root, 'node_modules'))
      await put('untracked dir/空 文件', binary)
      await put('-empty', Buffer.alloc(0))
      for (const name of ['.env', 'repo-ignored', 'global-ignored', 'node_modules/sentinel']) {
        await put(name, 'excluded sentinel\n')
      }
      const before = await snapshot(root)
      const mainBefore = linked ? await snapshot(main) : before
      const head = (await git(root, ['rev-parse', 'HEAD'])).toString().trim()
      const regular = '100644'
      const ignore = '.env\nnode_modules/\nignored-after-rm\n'
      const expectedIndex = {
        '.gitignore': ignore,
        'layer.txt': 'index\n',
        'run.sh': '#!/bin/sh\n',
        'stage-then-delete': 'new staged contents\n',
        'staged-only': 'staged\n',
        'unstaged-delete': 'still in index\n'
      }
      const expectedWork = {
        '-empty': '',
        '.gitignore': ignore,
        'layer.txt': 'disk\r\n',
        recreated: 'untracked replacement\n',
        'run.sh': '#!/bin/sh\n',
        'staged-only': 'staged\n',
        'untracked dir/空 文件': binary
      }
      await withCapturedWorkspace({ root, scratchRoot }, async (capture) => {
        expect(capture.headOid).toBe(head)
        expect(capture.originalRef).toBe(linked ? 'refs/heads/linked' : 'refs/heads/main')
        expect(
          await readCapture(capture, ['cat-file', 'blob', `${capture.headOid}:layer.txt`])
        ).toEqual(Buffer.from('head\n'))
        expect(await treeModes(capture, capture.indexTree)).toEqual({
          '.gitignore': regular,
          'layer.txt': regular,
          'run.sh': regular,
          'stage-then-delete': regular,
          'staged-only': regular,
          'unstaged-delete': regular
        })
        expect(await treeModes(capture, capture.workTree)).toEqual({
          '-empty': regular,
          '.gitignore': regular,
          'layer.txt': regular,
          recreated: regular,
          'run.sh': '100755',
          'staged-only': regular,
          'untracked dir/空 文件': regular
        })
        for (const [tree, expected] of [
          [capture.indexTree, expectedIndex],
          [capture.workTree, expectedWork]
        ] as const) {
          for (const [name, bytes] of Object.entries(expected)) {
            expect(await readCapture(capture, ['cat-file', 'blob', `${tree}:${name}`])).toEqual(
              typeof bytes === 'string' ? Buffer.from(bytes) : bytes
            )
          }
        }
        expect([...capture.inventory.untracked].sort()).toEqual([
          '-empty',
          'recreated',
          'untracked dir/空 文件'
        ])
        expect(await readCapture(capture, ['for-each-ref'])).toEqual(Buffer.alloc(0))
      })
      expect(await snapshot(root)).toEqual(before)
      if (linked) {
        expect(await snapshot(main)).toEqual(mainBefore)
      }
      expect(await readdir(scratchRoot)).toEqual([])
    },
    60_000
  )

  it('retains I when W equals H and cleans up if the consumer throws', async () => {
    const { root, scratchRoot } = await fixture()
    const file = path.join(root, 'layer.txt')
    await writeFile(file, 'staged\n')
    await git(root, ['add', '--', 'layer.txt'])
    await writeFile(file, 'head\n')
    const before = await snapshot(root)
    const rejected = new Error('consumer failed')
    await expect(
      withCapturedWorkspace({ root, scratchRoot }, async (capture) => {
        const headTree = await readCapture(capture, ['rev-parse', `${capture.headOid}^{tree}`])
        expect(capture.workTree).toBe(headTree.toString().trim())
        expect(capture.indexTree).not.toBe(capture.workTree)
        expect(
          await readCapture(capture, ['cat-file', 'blob', `${capture.indexTree}:layer.txt`])
        ).toEqual(Buffer.from('staged\n'))
        throw rejected
      })
    ).rejects.toBe(rejected)
    expect(await snapshot(root)).toEqual(before)
    expect(await readdir(scratchRoot)).toEqual([])
  })

  it('retains an index-only blob after the source index and ref release it and GC prunes it', async () => {
    const { root, scratchRoot } = await fixture()
    const file = path.join(root, 'staged-only')
    const stagedBytes = Buffer.from([0, 255, 13, 10, 0])
    await writeFile(file, stagedBytes)
    await git(root, ['add', '--', 'staged-only'])
    await writeFile(file, 'disk version\n')
    const blobOid = (await git(root, ['rev-parse', ':staged-only'])).toString().trim()
    const treeOid = (await git(root, ['write-tree'])).toString().trim()
    const commitOid = (
      await git(root, ['commit-tree', treeOid, '-p', 'HEAD', '-m', 'temporary root'])
    )
      .toString()
      .trim()
    const ref = 'refs/tags/capture-prune-fixture'
    await git(root, ['update-ref', ref, commitOid])

    await withCapturedWorkspace({ root, scratchRoot }, async (capture) => {
      expect(capture.indexTree).toBe(treeOid)
      await git(root, ['restore', '--staged', '--', 'staged-only'])
      await git(root, ['update-ref', '-d', ref, commitOid])
      await git(root, ['gc', '--prune=now'])
      await expect(git(root, ['cat-file', '-e', blobOid])).rejects.toMatchObject({ code: 1 })
      await expect(git(root, ['cat-file', '-e', treeOid])).rejects.toMatchObject({ code: 1 })
      expect(
        await readCapture(capture, ['cat-file', 'blob', `${capture.indexTree}:staged-only`])
      ).toEqual(stagedBytes)
      expect(
        await readCapture(capture, ['cat-file', 'blob', `${capture.workTree}:staged-only`])
      ).toEqual(Buffer.from('disk version\n'))
    })
    expect(await readdir(scratchRoot)).toEqual([])
  })

  it('retains a working tree that matched an unreachable source tree after pruning', async () => {
    const { root, scratchRoot } = await fixture()
    await writeFile(path.join(root, 'layer.txt'), 'working copy\n')
    await git(root, ['add', '--', 'layer.txt'])
    const tree = (await git(root, ['write-tree'])).toString().trim()
    await git(root, ['restore', '--staged', '--', 'layer.txt'])

    await withCapturedWorkspace({ root, scratchRoot }, async (capture) => {
      expect(capture.workTree).toBe(tree)
      await git(root, ['gc', '--prune=now'])
      await expect(git(root, ['cat-file', '-e', tree])).rejects.toMatchObject({ code: 1 })
      const blob = await readCapture(capture, ['cat-file', 'blob', `${capture.workTree}:layer.txt`])
      expect(blob.toString()).toBe('working copy\n')
    })
  })

  it('captures a checkout with an empty value for a custom Git attribute', async () => {
    const { root, scratchRoot } = await fixture()
    await writeFile(path.join(root, '.gitattributes'), '*.txt custom=\n')
    await git(root, ['add', '--', '.gitattributes'])

    await withCapturedWorkspace({ root, scratchRoot }, async (capture) => {
      const blob = await readCapture(capture, [
        'cat-file',
        'blob',
        `${capture.indexTree}:.gitattributes`
      ])
      expect(blob.toString()).toBe('*.txt custom=\n')
    })
  })

  it.each([
    ['intent-to-add', 'UNSUPPORTED_INDEX'],
    ['assume-unchanged', 'UNSUPPORTED_INDEX'],
    ['unknown-extension', 'UNSUPPORTED_INDEX'],
    ['v4', 'UNSUPPORTED_INDEX_VERSION'],
    ['symlink', 'UNSUPPORTED_FILE'],
    ['locked', 'SOURCE_BUSY_OR_UNKNOWN'],
    ['config-injection', 'UNSUPPORTED_REPOSITORY'],
    ['attributes', 'UNSUPPORTED_ATTRIBUTES']
  ])(
    'refuses %s without a source change',
    async (kind, code) => {
      const { root, scratchRoot } = await fixture()
      const indexPath = path.join(root, '.git', 'index')
      switch (kind) {
        case 'intent-to-add':
          await writeFile(path.join(root, 'intent'), 'intent\n')
          await git(root, ['add', '-N', '--', 'intent'])
          break
        case 'assume-unchanged':
          await git(root, ['update-index', '--assume-unchanged', '--', 'layer.txt'])
          break
        case 'unknown-extension': {
          const index = await readFile(indexPath)
          const body = Buffer.concat([index.subarray(0, -20), Buffer.from('UNKN\0\0\0\0')])
          await writeFile(
            indexPath,
            Buffer.concat([body, createHash('sha1').update(body).digest()])
          )
          break
        }
        case 'v4':
          await git(root, ['update-index', '--index-version=4'])
          break
        case 'symlink':
          await symlink('layer.txt', path.join(root, 'link'))
          break
        case 'locked':
          await writeFile(`${indexPath}.lock`, 'external lock')
          break
        case 'config-injection':
          vi.stubEnv('GIT_CONFIG_COUNT', '1')
          break
        case 'attributes':
          await writeFile(path.join(root, '.gitattributes'), '*.txt filter=external\n')
          await git(root, ['config', 'filter.external.clean', 'exit 99'])
          break
      }
      const before = await snapshot(root)
      await expect(
        withCapturedWorkspace({ root, scratchRoot }, () => expect.unreachable())
      ).rejects.toMatchObject({ code })
      expect(await snapshot(root)).toEqual(before)
      expect(await readdir(scratchRoot)).toEqual([])
    },
    60_000
  )

  it.each([false, true])(
    'refuses oversized or unreadable content (unreadable=%s)',
    async (unreadable) => {
      const { root, scratchRoot } = await fixture()
      const file = path.join(root, 'new-file')
      const index = path.join(root, '.git', 'index')
      const before = await readFile(index)
      await writeFile(file, 'new\n')
      await (unreadable ? chmod(file, 0) : truncate(file, 16 * 1024 * 1024 + 1))
      await expect(
        withCapturedWorkspace({ root, scratchRoot }, () => expect.unreachable())
      ).rejects.toMatchObject({
        code: unreadable ? 'UNSUPPORTED_FILE' : 'LIMIT_EXCEEDED'
      })
      const after = await readFile(index)
      expect(after.length).toBe(before.length)
      expect(after.equals(before)).toBe(true)
      expect(await readdir(scratchRoot)).toEqual([])
    },
    60_000
  )

  it.each([false, true])(
    'invalidates a capture on same-size replacement or cancellation (abort=%s)',
    async (abort) => {
      const { root, scratchRoot } = await fixture()
      const file = path.join(root, 'layer.txt')
      const index = path.join(root, '.git', 'index')
      const before = await readFile(index)
      const controller = new AbortController()
      vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
        const output = await realGitRunner(args, options)
        if (args.includes('write-tree') && options.env?.GIT_INDEX_FILE?.endsWith('/work-index')) {
          if (abort) {
            controller.abort()
          } else {
            const replacement = path.join(path.dirname(root), 'replacement')
            await writeFile(replacement, 'same\n')
            await rename(replacement, file)
          }
        }
        return output
      })
      await expect(
        withCapturedWorkspace({ root, scratchRoot, signal: controller.signal }, () =>
          expect.unreachable()
        )
      ).rejects.toMatchObject(abort ? { name: 'AbortError' } : { code: 'SOURCE_CHANGED' })
      const after = await readFile(index)
      expect(after.length).toBe(before.length)
      expect(after.equals(before)).toBe(true)
      expect(await readFile(file, 'utf8')).toBe(abort ? 'head\n' : 'same\n')
      expect(await readdir(scratchRoot)).toEqual([])
    },
    60_000
  )

  it('does not remove a replacement directory installed at the private Git path', async () => {
    const { root, scratchRoot } = await fixture()
    let sentinel = ''
    await expect(
      withCapturedWorkspace({ root, scratchRoot }, async ({ privateGitDir }) => {
        await rename(privateGitDir, path.join(scratchRoot, 'moved'))
        await mkdir(privateGitDir, { mode: 0o700 })
        sentinel = path.join(privateGitDir, 'sentinel')
        await writeFile(sentinel, 'replacement owner\n')
      })
    ).rejects.toMatchObject({ code: 'CAPTURE_FAILED' })
    expect(await readFile(sentinel, 'utf8')).toBe('replacement owner\n')
    expect(await readFile(path.join(scratchRoot, 'moved', 'HEAD'), 'utf8')).toMatch(
      /^ref: refs\/heads\//
    )
  })
})
