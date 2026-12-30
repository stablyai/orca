import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writableZcodeCatalogPath } from './zcode-writable-catalog'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('writableZcodeCatalogPath', () => {
  it('copies the Program Files catalog to a user-writable Windows cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-zcode-'))
    dirs.push(root)
    const source = join(root, 'Program Files', 'ZCode', 'zcode-builtin.json')
    await mkdir(join(root, 'Program Files', 'ZCode'), { recursive: true })
    await writeFile(source, '{"revision":7}')
    const dest = await writableZcodeCatalogPath(source, { USERPROFILE: join(root, 'user') }, 'win32')
    expect(dest).not.toBe(source)
    expect(dest.startsWith(join(root, 'user', '.zcode'))).toBe(true)
    expect(await readFile(dest, 'utf8')).toBe('{"revision":7}')
    const firstInode = (await stat(dest)).ino
    await writeFile(dest, '{"revision":1}')
    const replaced = await writableZcodeCatalogPath(source, { USERPROFILE: join(root, 'user') }, 'win32')
    expect(replaced).toBe(dest)
    expect(await readFile(dest, 'utf8')).toBe('{"revision":7}')
    expect((await stat(dest)).ino).not.toBe(firstInode)
    expect(await readdir(join(root, 'user', '.zcode', 'v2', 'orca'))).toEqual([
      basename(dest)
    ])
  })

  it('keeps the source path on non-Windows and when copying fails', async () => {
    expect(await writableZcodeCatalogPath('/opt/zcode/zcode-builtin.json', {}, 'linux')).toBe(
      '/opt/zcode/zcode-builtin.json'
    )
    const missing = await writableZcodeCatalogPath('/missing/zcode-builtin.json', {}, 'win32')
    expect(missing).toBe('/missing/zcode-builtin.json')
  })
})
