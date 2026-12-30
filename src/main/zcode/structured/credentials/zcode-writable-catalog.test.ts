import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writableZcodeCatalogPath } from './zcode-writable-catalog'

const originalPlatform = process.platform
const sourcePath = join('/Program Files', 'ZCode', 'zcode-builtin.json')
let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-zcode-'))
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  await rm(home, { recursive: true, force: true })
})

const copy = (contents: string) =>
  writableZcodeCatalogPath(
    { path: sourcePath, contents: Buffer.from(contents) },
    { USERPROFILE: home }
  )

describe('writableZcodeCatalogPath', () => {
  it('publishes one complete copy when several launches start together', async () => {
    const [destination, ...others] = await Promise.all(
      [1, 2, 3, 4].map(() => copy('{"revision":7}'))
    )
    const folder = join(home, '.zcode', 'v2', 'orca')
    expect(others).toEqual([destination, destination, destination])
    expect((await readdir(folder)).map((name) => join(folder, name))).toEqual([destination])
    expect(await readFile(destination, 'utf8')).toBe('{"revision":7}')
  })

  it('leaves an identical copy untouched and replaces an outdated one', async () => {
    const destination = await copy('{"revision":7}')
    await utimes(destination, 1000, 1000)
    await copy('{"revision":7}')
    expect((await stat(destination)).mtimeMs).toBe(1_000_000)
    expect(await copy('{"revision":8}')).toBe(destination)
    expect(await readFile(destination, 'utf8')).toBe('{"revision":8}')
  })

  it('keeps the installed catalog when no copy can be written', async () => {
    await mkdir(join(home, '.zcode'))
    await writeFile(join(home, '.zcode', 'v2'), '')
    expect(await copy('{"revision":7}')).toBe(sourcePath)
  })
})
