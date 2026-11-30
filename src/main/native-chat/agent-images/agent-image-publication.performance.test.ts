import type * as FileSystem from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishAgentImage } from './agent-image-publication'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import {
  ABANDONED_PART_MAX_AGE_MS,
  sweepAgentSessionAttachments
} from '../agent-session-attachments/agent-session-attachment-sweep'

const publication = vi.hoisted(
  (): {
    controller: AbortController | null
    afterWrite?: () => Promise<void>
  } => ({ controller: null })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystem>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...args)
      await publication.afterWrite?.()
      publication.controller?.abort()
    }
  }
})
const roots: string[] = []
afterEach(async () => {
  publication.controller = null
  publication.afterWrite = undefined
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('lets the store sweep a crash-left partial without removing the original', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-image-part-sweep-'))
  roots.push(root)
  const originalDir = join(root, '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01')
  const original = join(originalDir, 'original.png')
  await mkdir(originalDir)
  await writeFile(original, 'original bytes')
  const partWritten = Promise.withResolvers<void>()
  const stop = Promise.withResolvers<void>()
  const controller = new AbortController()
  publication.controller = controller
  publication.afterWrite = async () => {
    partWritten.resolve()
    await stop.promise
  }
  const publishing = publishAgentImage(
    { path: join(originalDir, 'view.png'), bytes: new Uint8Array([1, 2, 3]) },
    controller.signal
  )
  try {
    await partWritten.promise
    const fixedTime = 1_700_000_000_000
    const at = new Date(fixedTime)
    for (const entry of await readdir(root)) {
      if (entry.startsWith('fitted-')) {
        const dir = join(root, entry)
        for (const file of await readdir(dir)) {
          await utimes(join(dir, file), at, at)
        }
        await utimes(dir, at, at)
      }
    }
    const reopened = new AgentSessionAttachmentStore(root, { hasSession: () => true })
    await sweepAgentSessionAttachments(
      reopened,
      {
        listBeingSwept: () => [],
        markForSweep: () => false,
        finishSweep: () => {},
        pruneClaims: () => {}
      },
      fixedTime + ABANDONED_PART_MAX_AGE_MS + 10_000
    )
    expect(await readdir(originalDir)).toEqual(['original.png'])
    expect(await readdir(root)).toEqual(['0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'])
    expect(await readFile(original, 'utf8')).toBe('original bytes')
  } finally {
    stop.resolve()
    await expect(publishing).rejects.toThrow()
  }
})

it.each([10, 100])(
  'reclaims staging from %i cancelled publications and preserves a successor',
  async (count) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-image-publication-'))
    roots.push(root)
    const path = join(root, 'upload-dir', 'view.png')
    for (let attempt = 0; attempt < count; attempt += 1) {
      const controller = new AbortController()
      publication.controller = controller
      await expect(
        publishAgentImage({ path, bytes: new Uint8Array([1, 2, 3]) }, controller.signal)
      ).rejects.toThrow()
    }
    expect(await readdir(root)).toEqual([])
    publication.controller = null
    expect(await publishAgentImage({ path, bytes: new Uint8Array([4, 5, 6]) })).toBe(path)
    expect([...(await readFile(path))]).toEqual([4, 5, 6])
    expect(await readdir(root)).toEqual(['upload-dir'])
    expect(await readdir(join(root, 'upload-dir'))).toEqual(['view.png'])
  }
)
