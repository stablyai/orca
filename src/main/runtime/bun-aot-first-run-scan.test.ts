import { copyFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { describeBinary, isFirstRunScanPending, recordFirstRunScan } from './bun-aot-first-run-scan'

const BOOT = 1_800_000_000_000
const DAY = 24 * 60 * 60_000
let root: string
let binary: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-first-run-scan-'))
  binary = join(root, 'orca-runtime')
  await writeFile(binary, 'runtime')
})

afterEach(() => rm(root, { recursive: true, force: true }))

it('scans again only after the file is replaced or the computer restarts', async () => {
  expect(await isFirstRunScanPending(root, binary, BOOT)).toBe(true)
  await recordFirstRunScan(root, await describeBinary(binary), BOOT)
  expect(await isFirstRunScanPending(root, binary, BOOT + 2_000)).toBe(false)
  expect(await isFirstRunScanPending(root, binary, BOOT + DAY)).toBe(true)

  await copyFile(binary, `${binary}.next`)
  await rename(`${binary}.next`, binary)
  expect(await isFirstRunScanPending(root, binary, BOOT)).toBe(true)
})
