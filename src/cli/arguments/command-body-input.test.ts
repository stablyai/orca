import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { readTextOrFileFlag } from './command-body-input'

describe('readTextOrFileFlag --body-file from a WSL shell', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.unstubAllEnvs()
  })

  it('reads a typed Linux absolute path inside the caller distro', async () => {
    // The Windows CLI runs for a WSL caller whose typed paths are Linux; stub so every OS covers it.
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Orca-Test-Distro')
    const flags = new Map([['body-file', '/home/me/../me/orca-missing-reply.md']])

    const message = await readTextOrFileFlag(flags, 'C:\\src\\app', 'body', true).then(
      () => '',
      (error: Error) => error.message
    )

    expect(message).toMatch(
      /^Could not read \\\\wsl\.localhost\\Orca-Test-Distro\\home\\me\\orca-missing-reply\.md: /
    )
  })
})

describe('readTextOrFileFlag --<flag>-file saved by a Windows editor', () => {
  it('drops the UTF-8 BOM so JSON flags like --values-file parse', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-bom-'))
    try {
      const file = join(dir, 'rows.json')
      await writeFile(file, '\uFEFF[["Ada",42]]')

      const text = await readTextOrFileFlag(new Map([['values-file', file]]), dir, 'values', true)

      expect(text).toBe('[["Ada",42]]')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('decodes a UTF-16LE file written by PowerShell Out-File', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-bom-'))
    try {
      const file = join(dir, 'body.md')
      // BOM + UTF-16LE bytes for 嗨🙂
      await writeFile(file, Buffer.from('fffee8553dd842de', 'hex'))

      const text = await readTextOrFileFlag(new Map([['body-file', file]]), dir, 'body', true)

      expect(text).toBe('嗨🙂')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('decodes a UTF-16BE file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-bom-'))
    try {
      const file = join(dir, 'body.md')
      // BOM + UTF-16BE bytes for Hello, Orca
      await writeFile(file, Buffer.from('feff00480065006c006c006f002c0020004f007200630061', 'hex'))

      const text = await readTextOrFileFlag(new Map([['body-file', file]]), dir, 'body', true)

      expect(text).toBe('Hello, Orca')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
