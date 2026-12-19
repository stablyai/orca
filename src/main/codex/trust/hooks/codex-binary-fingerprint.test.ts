import { mkdtemp, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { fingerprintCodex, fingerprintCodexSync } from './codex-binary-fingerprint'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function replaceKeepingMtime(path: string, bytes: string, mtime: Date): Promise<void> {
  await writeFile(`${path}.next`, bytes)
  await utimes(`${path}.next`, mtime, mtime)
  await rename(`${path}.next`, path)
}

it('keeps the fingerprint for an identical reinstall and changes it for new bytes of the same size', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-fingerprint-'))
  dirs.push(dir)
  const codex = join(dir, 'codex')
  const mtime = new Date('2026-01-02T03:04:05Z')
  await replaceKeepingMtime(codex, 'codex-v1', mtime)
  const original = await fingerprintCodex(codex)
  const originalInode = (await stat(codex)).ino

  await replaceKeepingMtime(codex, 'codex-v1', mtime)
  expect((await stat(codex)).ino).not.toBe(originalInode)
  expect(await fingerprintCodex(codex)).toBe(original)
  expect(fingerprintCodexSync(codex)).toBe(original)

  await replaceKeepingMtime(codex, 'codex-v2', mtime)
  expect(await fingerprintCodex(codex)).not.toBe(original)
  expect(fingerprintCodexSync(codex)).toBe(await fingerprintCodex(codex))
})
