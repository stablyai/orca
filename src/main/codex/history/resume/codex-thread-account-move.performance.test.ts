import { appendFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
        // Eight directories, two snapshots, open, handle stat and a Unix helper lookup.
        // Bun also routes each promises.opendir through fs.opendir.
        ceiling: {
          fs: process.platform === 'win32' ? 12 : process.versions.bun ? 21 : 13,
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
