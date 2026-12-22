import type { ChildProcess } from 'node:child_process'
import type * as processHost from '@orca/process-host'
import { appendFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

// Bun snapshots named imports, so route them through the same object countIo instruments.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof fs }>()
  return new Proxy(actual, {
    get: (exports, key) => (key === 'default' ? exports.default : Reflect.get(exports.default, key))
  })
})

// PR #76652: cancelling a history comparison must stop after one read at either account size.
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function seed(size: number) {
  const root = await fs.mkdtemp(join(tmpdir(), 'codex-move-'))
  roots.push(root)
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
  const threadId = '01a1873b-dd61-7641-926c-60dddd810887'
  const fromHome = join(root, 'from')
  const toHome = join(root, 'to')
  const dir = (home: string) => join(home, 'sessions', '2026', '10', '29')
  const name = (id: string) => `rollout-2026-10-29T16-06-51-${id}.jsonl`
  const source = join(dir(fromHome), name(threadId))
  const target = join(dir(toHome), name(threadId))
  for (const path of [dir(fromHome), dir(toHome), join(toHome, 'thread-writer-locks')]) {
    await fs.mkdir(path, { recursive: true })
  }
  for (let i = 1; i < size; i++) {
    const file = name(threadId.slice(0, -12) + String(i).padStart(12, '0'))
    await Promise.all([
      fs.writeFile(join(dir(fromHome), file), ''),
      fs.writeFile(join(dir(toHome), file), '')
    ])
  }
  const before = `${'a'.repeat(2 * 1024 * 1024)}\n`
  await fs.writeFile(source, `${before}b\n`)
  await fs.writeFile(target, before)
  const file = await fs.open(target)
  const proto = Object.getPrototypeOf(file)
  await file.close()
  return { threadId, fromHome, toHome, source, target, before, proto }
}

type Fixture = Awaited<ReturnType<typeof seed>>

async function expectTarget({ target, before }: Fixture, suffix = '') {
  expect(await fs.readFile(target, 'utf8')).toBe(before + suffix)
}

async function compare(
  { threadId, fromHome, toHome, source, target, proto }: Fixture,
  scenario: 'cancel' | 'append target' | 'append source'
) {
  let current = true
  const rename = vi.spyOn(fs, 'rename')
  const link = vi.spyOn(fs, 'link')
  const copy = vi.spyOn(fs, 'copyFile')
  const read = proto.read
  const reads = vi.spyOn(proto, 'read').mockImplementationOnce(async function (
    this: unknown,
    ...args: unknown[]
  ) {
    const result = await read.apply(this, args)
    if (scenario === 'cancel') {
      current = false
    } else {
      appendFileSync(scenario === 'append target' ? target : source, 'local\n')
    }
    return result
  })
  try {
    await moveCodexThreadIntoAccountHome({ threadId, fromHome, toHome, current: () => current })
    expect(reads.mock.calls.length).toBeGreaterThan(0)
    if (scenario === 'cancel') {
      expect(reads.mock.calls.length).toBe(1)
      expect(link.mock.calls.length + copy.mock.calls.length).toBe(0)
    }
    expect(rename.mock.calls.length).toBe(0)
  } finally {
    reads.mockRestore()
  }
}

it('stops after one read at 100 and 1,000 sessions', async () => {
  const io = countIo()
  try {
    await expectIoAtScale(
      seed,
      async (state) => {
        io.spy('fs', state.proto, 'stat')
        await compare(state, 'cancel')
      },
      {
        n: 100,
        // Eight directories, one twin stat, two snapshots, open and handle stat.
        // Bun also routes each promises.opendir through fs.opendir.
        ceiling: {
          fs: process.versions.bun ? 21 : 13,
          rpc: 0,
          sql: 0
        },
        cleanup: expectTarget,
        io
      }
    )
  } finally {
    io.restore()
  }
})

it.each(['append target', 'append source'] as const)(
  'stops before publication after a change during comparison (%s)',
  async (scenario) => {
    const state = await seed(1)
    await compare(state, scenario)
    await expectTarget(state, scenario === 'append target' ? 'local\n' : '')
  }
)

// #76652 started a writer lock process for each segment, even for identical copies.
const helpers = vi.hoisted(() => [] as ChildProcess[])
vi.mock('@orca/process-host', async (importOriginal) => {
  const host = await importOriginal<typeof processHost>()
  return {
    ...host,
    spawnProcess(options: Parameters<typeof host.spawnProcess>[0]) {
      const child = host.spawnProcess(options)
      if (child.pid !== undefined && options.env?.ORCA_CODEX_THREAD_IDS) {
        helpers.push(child)
      }
      return child
    }
  }
})

async function segments(size: number) {
  helpers.length = 0
  const { threadId, fromHome, toHome, target, proto } = await seed(1)
  const files = Array.from({ length: size }, (_, i) =>
    i === 0
      ? target
      : target.replace('.jsonl', `_${threadId.slice(0, -12)}${String(i).padStart(12, '0')}.jsonl`)
  )
  for (const path of files) {
    await fs.writeFile(path, 'one\n')
    await fs.writeFile(path.replace(toHome, fromHome), 'one\ntwo\n')
  }
  return { files, proto, args: { threadId, fromHome, toHome } }
}

it.each([1, 100, 1000])(
  'holds once for %i grown segments and never for equal or missing copies',
  async (size) => {
    const { files, args } = await segments(size)
    for (const mode of ['move', 'return'] as const) {
      for (const path of files) {
        await fs.writeFile(path, 'one\n')
      }
      helpers.length = 0
      await moveCodexThreadIntoAccountHome({ ...args, mode })
      expect(helpers).toHaveLength(1)
      for (const path of files) {
        expect(await fs.readFile(path, 'utf8')).toBe('one\ntwo\n')
      }
      helpers.length = 0
      await moveCodexThreadIntoAccountHome({ ...args, mode })
      expect(helpers).toHaveLength(0)
      for (const path of files) {
        await fs.unlink(path)
      }
      const opened = vi.spyOn(fs, 'opendir')
      const listed = vi.spyOn(fs, 'readdir')
      await moveCodexThreadIntoAccountHome({ ...args, mode })
      expect.soft(opened.mock.calls.length + listed.mock.calls.length).toBe(8)
      opened.mockRestore()
      listed.mockRestore()
      expect(helpers).toHaveLength(0)
      for (const path of files) {
        expect(await fs.readFile(path, 'utf8')).toBe('one\ntwo\n')
        await fs.unlink(path)
      }
    }
  },
  30000
)

it.each(['cancel', 'kill'])(
  'stops after %s between appends and completes on retry',
  async (action) => {
    const { files, args, proto } = await segments(3)
    let current = true
    const write = proto.write
    vi.spyOn(proto, 'write').mockImplementationOnce(async function (
      this: unknown,
      ...args: unknown[]
    ) {
      const result = await write.apply(this, args)
      if (action === 'cancel') {
        current = false
      } else {
        helpers[0].kill()
      }
      return result
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await moveCodexThreadIntoAccountHome({ ...args, current: () => current })
    expect(warn.mock.calls.length).toBe(action === 'cancel' ? 0 : 1)
    expect(await fs.readdir(dirname(files[0]))).toHaveLength(3)
    const read = () => Promise.all(files.map((path) => fs.readFile(path, 'utf8')))
    expect((await read()).sort()).toEqual(['one\n', 'one\n', 'one\ntwo\n'])
    await moveCodexThreadIntoAccountHome(args)
    expect(await read()).toEqual(Array(3).fill('one\ntwo\n'))
  }
)

it.each(['move', 'return'] as const)(
  'refuses a partial append on %s and completes on retry',
  async (mode) => {
    const { files, args, proto } = await segments(1)
    const text = `one\n${'two\n'.repeat(262144)}`
    const source = files[0].replace(args.toHome, args.fromHome)
    await fs.writeFile(source, `${text}three\n`)
    const write = proto.write
    const spy = vi
      .spyOn(proto, 'write')
      .mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error('disk full'))
    await expect(moveCodexThreadIntoAccountHome({ ...args, mode })).rejects.toThrow()
    spy.mockRestore()
    expect(await fs.readFile(files[0], 'utf8')).toBe(text)
    await moveCodexThreadIntoAccountHome({ ...args, mode })
    expect(await fs.readFile(files[0], 'utf8')).toBe(`${text}three\n`)
  }
)
