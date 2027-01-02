import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { TransferPathError, packFiles, unpackFiles } from './worker-transfer-files'

// A small cap stands in for the real 2 GiB one, which a test cannot unpack past.
vi.mock('#shared/orchestration/transfer/worker-transfer-contract', async (actual) => ({
  ...(await actual<object>()),
  WORKER_TRANSFER_MAX_BYTES_LIMIT: 64 * 1024
}))

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
  root = undefined
})

it('refuses a received archive that unpacks past the size cap, leaving nothing behind', async () => {
  const dir = (root = mkdtempSync(join(tmpdir(), 'orca-transfer-cap-')))
  const source = join(dir, 'source')
  const staging = join(dir, 'staging')
  mkdirSync(source)
  mkdirSync(staging)
  writeFileSync(join(source, 'big.bin'), Buffer.alloc(1024 * 1024))
  const plain = join(dir, 'plain.tar')
  execFileSync('tar', ['-cf', plain, '-C', source, 'big.bin'])
  const archive = join(dir, 'files.tar.zst')
  writeFileSync(archive, zstdCompressSync(readFileSync(plain)))

  const dest = join(dir, 'inbox')
  await expect(unpackFiles(archive, staging, dest, ['big.bin'])).rejects.toBeInstanceOf(
    TransferPathError
  )
  expect(existsSync(join(dest, 'big.bin'))).toBe(false)
  expect(existsSync(join(staging, 'received.tar'))).toBe(false)
})

it('sends a file whose name starts with a hyphen', async () => {
  const dir = (root = mkdtempSync(join(tmpdir(), 'orca-transfer-hyphen-')))
  const source = join(dir, 'source')
  mkdirSync(source)
  writeFileSync(join(source, '-draft.txt'), 'draft')
  const archive = await packFiles(source, ['-draft.txt'], dir)

  const dest = join(dir, 'inbox')
  await unpackFiles(archive, dir, dest, ['-draft.txt'])
  expect(readFileSync(join(dest, '-draft.txt'), 'utf8')).toBe('draft')
})
