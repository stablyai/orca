import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { reclaimChatTemporaryBudget } from './native-chat-temporary-budget'
import { prepareChatTemporaryFolder } from './native-chat-temporary-folder'
import { proveTemporaryGeneratedOutput } from './native-chat-temporary-git-output-proof'
import type { TemporaryCheckoutCursor } from './native-chat-temporary-checkouts'
import { createTemporaryGeneratedOutputGate } from './native-chat-temporary-process-paths'

it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
  'reclaims inactive generated files in a working chat while retaining dirty source, unpublished history, alternates providers and a live checkout',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-temp-budget-'))
    let child: ReturnType<typeof spawnProcess> | undefined
    try {
      const key = 'a'.repeat(32)
      const folder = await prepareChatTemporaryFolder(directory, key)
      const provider = join(folder, 'provider')
      const consumer = join(folder, 'consumer')
      const active = join(folder, 'active')
      await mkdir(provider)
      const git = (path: string, args: string[]) => gitExecFileAsync(args, { cwd: path })
      await git(provider, ['init'])
      await writeFile(join(provider, 'package.json'), '{}')
      await writeFile(join(provider, '.gitignore'), 'node_modules/\ndist/\n')
      await writeFile(join(provider, 'source.txt'), 'unpublished committed source')
      await git(provider, ['add', '.'])
      await git(provider, [
        '-c',
        'user.name=Cleanup',
        '-c',
        'user.email=cleanup@example.invalid',
        'commit',
        '-m',
        'unpublished source'
      ])
      const head = (await git(provider, ['rev-parse', 'HEAD'])).stdout.trim()
      await git(folder, ['clone', '--shared', provider, consumer])
      await git(folder, ['clone', '--shared', provider, active])
      const alternates = await readFile(
        join(consumer, '.git', 'objects', 'info', 'alternates'),
        'utf8'
      )
      await writeFile(join(provider, 'source.txt'), 'only copy of dirty source')
      for (const path of [provider, consumer, active]) {
        await mkdir(join(path, 'node_modules'))
        await writeFile(join(path, 'node_modules', 'cache'), 'regenerable dependency')
      }
      await mkdir(join(provider, 'dist', '.git'), { recursive: true })
      await writeFile(join(provider, 'dist', 'source.txt'), 'nested repository source')
      child = spawnProcess({
        program: process.execPath,
        args: ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000)'],
        cwd: active,
        env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
      })
      const stdout = child.stdout
      if (!stdout) {
        throw new Error('Test child has no readiness stream')
      }
      await once(stdout, 'data')
      const options = {
        now: Date.UTC(2100, 0, 1),
        maxChatBytes: 1,
        minimumFreeBytes: 0,
        generatedIdleMs: 0,
        sessionKeys: new Set([key]),
        canRemoveSession: () => false,
        canRemoveGeneratedOutput: createTemporaryGeneratedOutputGate(),
        isGeneratedOutput: proveTemporaryGeneratedOutput
      }
      expect(
        (
          await reclaimChatTemporaryBudget(directory, {
            ...options,
            apply: true,
            canRemoveGeneratedOutput: () => null
          })
        ).removed
      ).toBe(0)
      const preview = await reclaimChatTemporaryBudget(directory, options)
      expect(preview.chats[0].candidates).toBe(2)
      expect(await readFile(join(provider, 'node_modules', 'cache'), 'utf8')).toBe(
        'regenerable dependency'
      )
      const cursor = { checkouts: new Map<string, TemporaryCheckoutCursor>() }
      let reclaimed = 0
      const first = await reclaimChatTemporaryBudget(directory, {
        ...options,
        apply: true,
        cursor,
        isStopped: () => reclaimed > 0,
        onReclaimed: () => {
          reclaimed++
        }
      })
      expect(first).toMatchObject({ removed: 1, failed: 0 })
      const result = await reclaimChatTemporaryBudget(directory, {
        ...options,
        apply: true,
        cursor
      })
      expect(result).toMatchObject({ removed: 1, failed: 0 })
      await expect(readFile(join(provider, 'node_modules', 'cache'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      await expect(readFile(join(consumer, 'node_modules', 'cache'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      expect(await readFile(join(active, 'node_modules', 'cache'), 'utf8')).toBe(
        'regenerable dependency'
      )
      expect(await readFile(join(provider, 'source.txt'), 'utf8')).toBe('only copy of dirty source')
      expect(await readFile(join(provider, 'dist', 'source.txt'), 'utf8')).toBe(
        'nested repository source'
      )
      expect(await readFile(join(consumer, '.git', 'objects', 'info', 'alternates'), 'utf8')).toBe(
        alternates
      )
      expect((await git(consumer, ['rev-parse', 'HEAD'])).stdout.trim()).toBe(head)
      expect((await git(consumer, ['show', 'HEAD:source.txt'])).stdout.trim()).toBe(
        'unpublished committed source'
      )
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill()
        await exited
      }
      await rm(directory, { recursive: true, force: true })
    }
  }
)
