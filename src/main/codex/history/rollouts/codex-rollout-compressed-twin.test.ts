import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { preferPlainRolloutTwin } from './codex-rollout-compressed-twin'

describe('preferPlainRolloutTwin', () => {
  let folder: string
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'codex-rollout-twin-'))
  })
  afterEach(() => rm(folder, { recursive: true, force: true }))

  it('picks the newer twin whichever form the walk met', async () => {
    const plain = join(folder, 'rollout-2026-10-29T16-06-51-thread.jsonl')
    await writeFile(`${plain}.zst`, 'compressed')
    await utimes(`${plain}.zst`, 2_000, 2_000)
    expect(await preferPlainRolloutTwin(`${plain}.zst`)).toBe(`${plain}.zst`)

    // A stale plain rollout must not shadow a newer compressed store.
    await writeFile(plain, 'stale-plain')
    await utimes(plain, 1_000, 1_000)
    expect(await preferPlainRolloutTwin(`${plain}.zst`)).toBe(`${plain}.zst`)
    expect(await preferPlainRolloutTwin(plain)).toBe(`${plain}.zst`)

    // A strictly newer plain rollout wins over the compressed form.
    await writeFile(plain, 'newer-plain')
    await utimes(plain, 3_000, 3_000)
    expect(await preferPlainRolloutTwin(`${plain}.zst`)).toBe(plain)
    expect(await preferPlainRolloutTwin(plain)).toBe(plain)
  })
})
