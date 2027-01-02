import type * as NodeFsPromises from 'node:fs/promises'
import {
  appendFile,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as legacyResume from './codex-legacy-session-resume'
import { moveCodexThreadIntoAccountHome } from './codex-thread-account-move'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return { ...actual, link: vi.fn(actual.link) }
})

const thread = '01a1873b-dd61-7641-926c-60dddd810887'
const plain = `rollout-2026-10-29T16-06-51-${thread}.jsonl`
const compressed = `${plain}.zst`

describe('moving a compressed Codex thread into another account home', () => {
  let root: string
  let from: string
  let to: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-account-move-'))
    // The move also searches the default homes, which must not be this machine's.
    vi.stubEnv('HOME', join(root, 'home'))
    vi.stubEnv('USERPROFILE', join(root, 'home'))
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    ;[from, to] = [join(root, 'from'), join(root, 'to')]
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  const at = (home: string, name = compressed) => join(home, 'sessions', '2026', '10', '29', name)

  // Codex keeps a rollout's mtime when it compresses it.
  async function rollout(home: string, contents: string, name = compressed, modified = 1_000) {
    await mkdir(dirname(at(home, name)), { recursive: true })
    await writeFile(at(home, name), contents)
    await utimes(at(home, name), modified, modified)
  }

  const move = () =>
    moveCodexThreadIntoAccountHome({ threadId: thread, fromHome: from, toHome: to })

  it('keeps a compressed rollout in the target unless the source has newer turns', async () => {
    await rollout(to, 'target', compressed, 2_000)
    await rollout(from, 'source')
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('target')

    await rm(at(from))
    await rollout(from, 'older', plain, 1_000)
    await move()
    await expect(readFile(at(to, plain))).rejects.toThrow('ENOENT')

    await rollout(from, 'newer', plain, 3_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('newer')
  })

  it('brings the plain rollout another home kept appending to, not a stale compressed one', async () => {
    await rollout(from, 'stale', compressed, 1_000)
    await rollout(join(root, 'home', '.codex'), 'current', plain, 2_000)
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('current')
    await expect(readFile(at(to))).rejects.toThrow('ENOENT')
  })

  it('replaces both stale twins in the target when target compressed is newer than target plain', async () => {
    await rollout(to, 'older-plain', plain, 500)
    await rollout(to, 'stale-compressed', compressed, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    await move()
    expect(await readFile(at(to), 'utf8')).toBe('newer-compressed')
    expect(await readdir(dirname(at(to)))).toEqual([compressed])
  })

  it('brings every rollout segment of a reverted thread along', async () => {
    const continuation = `rollout-2026-12-17T09-00-00-${thread}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`
    const reverted = `rollout-2026-12-18T09-00-00-${thread}_01a24f34-b902-7b40-8dd4-1b544fa779a2.jsonl.zst`
    await rollout(from, 'before-revert', plain)
    for (const [day, name] of [
      ['17', continuation],
      ['18', reverted]
    ]) {
      const segment = join(from, 'sessions', '2026', '12', day, name)
      await mkdir(dirname(segment), { recursive: true })
      await writeFile(segment, `segment-${day}`)
    }
    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe('before-revert')
    expect(await readFile(join(to, 'sessions', '2026', '12', '17', continuation), 'utf8')).toBe(
      'segment-17'
    )
    expect(await readFile(join(to, 'sessions', '2026', '12', '18', reverted), 'utf8')).toBe(
      'segment-18'
    )
  })

  it('brings the rollouts a side chat continues from, even when the target already holds it', async () => {
    const [parentThread, parentId, grandparent] = [
      '01a1873b-0000-7641-926c-60dddd810001',
      '01a1873b-0000-7641-926c-60dddd810002',
      '01a1873b-0000-7641-926c-60dddd810003'
    ]
    const meta = (base: string) =>
      `${JSON.stringify({ type: 'session_meta', payload: { history_mode: 'paginated', history_base: { thread_id: base } } })}\n`
    const parent = `rollout-2026-10-29T09-00-00-${parentThread}_${parentId}.jsonl`
    const archived = `rollout-2026-10-28T09-00-00-${grandparent}.jsonl`
    await rollout(from, meta(parentId), plain)
    await rollout(to, meta(parentId), plain)
    await rollout(from, meta(grandparent), parent)
    await mkdir(join(from, 'archived_sessions'))
    // A cycle back to the parent must end the walk.
    await writeFile(join(from, 'archived_sessions', archived), meta(parentId))

    await move()

    expect(await readFile(at(to, parent), 'utf8')).toBe(meta(grandparent))
    expect(await readFile(join(to, 'archived_sessions', archived), 'utf8')).toBe(meta(parentId))
    expect(await readFile(at(from, parent), 'utf8')).toBe(meta(grandparent))
    expect(await readdir(join(from, 'archived_sessions'))).toEqual([archived])

    await rm(at(from, parent))
    await rm(at(to, parent))
    await move()
    await expect(readFile(at(to, parent))).rejects.toThrow('ENOENT')
  })

  it('refreshes only an exact-prefix history base and leaves other existing copies alone', async () => {
    const parentThread = '01a1873b-0000-7641-926c-60dddd810004'
    const parent = `rollout-2026-10-29T09-00-00-${parentThread}.jsonl`
    const child = `${JSON.stringify({ type: 'session_meta', payload: { history_mode: 'paginated', history_base: { thread_id: parentThread } } })}\n`
    const complete = `${'parent-record\n'.repeat(32)}complete-parent\n`
    const prefix = complete.slice(0, -19)
    const divergent = `${prefix.slice(0, -1)}!`
    await rollout(from, child, plain)
    await rollout(from, complete, parent)
    await rollout(to, prefix, parent)

    await move()
    expect(await readFile(at(to, parent), 'utf8')).toBe(complete)

    for (const targetBytes of [divergent, complete, `${complete}future\n`]) {
      await rm(at(to, parent))
      await rollout(to, targetBytes, parent)
      const before = await stat(at(to, parent), { bigint: true })
      await move()
      const after = await stat(at(to, parent), { bigint: true })
      expect(after.dev).toBe(before.dev)
      expect(after.ino).toBe(before.ino)
      expect(after.mtimeNs).toBe(before.mtimeNs)
      expect(await readFile(at(to, parent), 'utf8')).toBe(targetBytes)
    }
  })

  it('never leaves a stale copy of a side chat parent when homes cannot be hard linked', async () => {
    const parentThread = '01a1873b-0000-7641-926c-60dddd810001'
    const parent = `rollout-2026-10-29T09-00-00-${parentThread}.jsonl`
    const child = `${JSON.stringify({ type: 'session_meta', payload: { history_mode: 'paginated', history_base: { thread_id: parentThread } } })}\n`
    await rollout(from, child, plain)
    await rollout(from, 'first turn\n', parent)
    const refused = Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
    vi.mocked(link).mockRejectedValueOnce(refused)

    await move()
    expect(await readFile(at(to, plain), 'utf8')).toBe(child)
    await expect(readFile(at(to, parent))).rejects.toThrow('ENOENT')

    await appendFile(at(from, parent), 'newer turn\n')
    await moveCodexThreadIntoAccountHome({ threadId: parentThread, fromHome: from, toHome: to })
    expect(await readFile(at(to, parent), 'utf8')).toBe('first turn\nnewer turn\n')
  })

  it('restores both target twins if replacement installation fails', async () => {
    await rollout(to, 'older-plain', plain, 500)
    await rollout(to, 'target-backup', compressed, 1_000)
    await rollout(from, 'newer-compressed', compressed, 3_000)
    const spy = vi
      .spyOn(legacyResume, 'prepareCodexAccountRestartResume')
      .mockRejectedValueOnce(new Error('install-failed'))
    try {
      await expect(move()).rejects.toThrow('install-failed')
      expect(await readFile(at(to), 'utf8')).toBe('target-backup')
      expect(await readFile(at(to, plain), 'utf8')).toBe('older-plain')
      expect((await readdir(dirname(at(to)))).sort()).toEqual([plain, compressed])
    } finally {
      spy.mockRestore()
    }
  })
})
