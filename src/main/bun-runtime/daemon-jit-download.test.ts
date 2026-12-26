import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readdir, readFile, rm, truncate } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  daemonJitInstallPath,
  installDaemonJitRuntime,
  isCheckedDaemonJitRuntime
} from './daemon-jit-download'

const VERSION = '1.4.322'
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const program = (version: string): Buffer =>
  Buffer.from(
    `#!/bin/sh\n[ "$1" = --identity ] && echo "${version} ${process.platform}-${process.arch}"\nexit 0\n`
  )
const checksums = (packed: Buffer, unpacked: Buffer): string =>
  `${sha256(packed)}  a.zst\n${sha256(unpacked)}  a\n`

let root = ''
let server: Server
let files: Record<string, Buffer | string> = {}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daemon-jit-'))
  server = createServer((req, res) => {
    const body = files[req.url ?? '']
    res.writeHead(body === undefined ? 404 : 200)
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
  await rm(root, { recursive: true, force: true })
})

function install(isWanted = (): boolean => true) {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return installDaemonJitRuntime({
    url: `http://127.0.0.1:${String(port)}/a.zst`,
    installPath: daemonJitInstallPath(root, VERSION),
    appVersion: VERSION,
    signal: new AbortController().signal,
    isWanted,
    retryDelayMs: 0
  })
}

const installedFiles = (): Promise<string[]> =>
  readdir(dirname(daemonJitInstallPath(root, VERSION))).then((names) => names.sort())

describe.skipIf(process.platform === 'win32')('installDaemonJitRuntime', () => {
  const good = program(VERSION)
  const packed = zstdCompressSync(good)
  const older = program('1.4.321')
  const packedPastLimit = zstdCompressSync(Buffer.alloc(201 * 1024 * 1024))

  it.each([
    ['no checksum file', packed, undefined, 'checksum_missing'],
    ['another download', zstdCompressSync(older), checksums(packed, good), 'checksum_mismatch'],
    ['other unpacked bytes', packed, checksums(packed, older), 'checksum_mismatch'],
    ['no unpacked checksum', packed, `${sha256(packed)}  a.zst\n`, 'checksum_invalid'],
    ['a file that is not zstd', good, checksums(good, good), 'unpack_failed'],
    [
      'a build of another version',
      zstdCompressSync(older),
      checksums(zstdCompressSync(older), older),
      'self_check_failed'
    ],
    [
      'a file that unpacks past the limit',
      packedPastLimit,
      checksums(packedPastLimit, good),
      'too_large'
    ]
  ])('installs nothing and leaves nothing behind for %s', async (_name, body, sums, code) => {
    files = { '/a.zst': body, ...(sums === undefined ? {} : { '/a.zst.sha256': sums }) }
    await expect(install()).rejects.toMatchObject({ code })
    expect(await installedFiles()).toEqual([])
  })

  it('installs nothing once the switch no longer selects this install', async () => {
    files = { '/a.zst': packed, '/a.zst.sha256': checksums(packed, good) }
    await expect(install(() => false)).rejects.toMatchObject({ code: 'aborted' })
    expect(await installedFiles()).toEqual([])
  })

  it('survives app instances installing at the same time', async () => {
    files = { '/a.zst': packed, '/a.zst.sha256': checksums(packed, good) }
    await Promise.all([install(), install(), install()])
    const installed = await readFile(daemonJitInstallPath(root, VERSION))
    expect(installed.length).toBe(good.length)
    expect(installed.equals(good)).toBe(true)
    expect(await installedFiles()).toEqual(['orca-daemon-runtime', 'orca-daemon-runtime.checked'])
  })

  it('no longer counts as checked once the file changed or cannot run', async () => {
    files = { '/a.zst': packed, '/a.zst.sha256': checksums(packed, good) }
    const path = daemonJitInstallPath(root, VERSION)
    await install()
    expect(await isCheckedDaemonJitRuntime(path)).toBe(true)
    await chmod(path, 0o644)
    expect(await isCheckedDaemonJitRuntime(path)).toBe(false)
    await chmod(path, 0o755)
    await truncate(path, 4)
    expect(await isCheckedDaemonJitRuntime(path)).toBe(false)
  })
})
