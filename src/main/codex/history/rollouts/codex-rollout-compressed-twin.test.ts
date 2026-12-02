import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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

  it('picks the plain rollout Codex reads first whichever form the walk met', async () => {
    const plain = join(folder, 'rollout-2026-10-29T16-06-51-thread.jsonl')
    await writeFile(`${plain}.zst`, 'compressed')
    expect(await preferPlainRolloutTwin(`${plain}.zst`)).toBe(`${plain}.zst`)
    await writeFile(plain, 'plain')
    expect(await preferPlainRolloutTwin(`${plain}.zst`)).toBe(plain)
    expect(await preferPlainRolloutTwin(plain)).toBe(plain)
  })
})
