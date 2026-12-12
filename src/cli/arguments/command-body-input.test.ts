import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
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

  it('decodes a UTF-16LE file, the Windows PowerShell 5.1 Out-File default', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-bom-'))
    try {
      const file = join(dir, 'body.md')
      await writeFile(file, Buffer.from('fffee8553dd842de', 'hex'))

      const text = await readTextOrFileFlag(new Map([['body-file', file]]), dir, 'body', true)

      expect(text).toBe('嗨🙂')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses a UTF-32 file instead of sending NULs between its letters', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-bom-'))
    try {
      const file = join(dir, 'body.md')
      await writeFile(file, Buffer.from('fffe000041000000', 'hex'))

      await expect(
        readTextOrFileFlag(new Map([['body-file', file]]), dir, 'body', true)
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('UTF-32')
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('decodes UTF-16LE piped to --body-file -', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
    Object.defineProperty(process, 'stdin', {
      value: Readable.from([Buffer.from('fffee8553dd842de', 'hex')]),
      configurable: true
    })
    try {
      const text = await readTextOrFileFlag(new Map([['body-file', '-']]), tmpdir(), 'body', true)

      expect(text).toBe('嗨🙂')
    } finally {
      Object.defineProperty(process, 'stdin', stdin)
    }
  })
})

describe('readTextOrFileFlag with a blank file or stdin', () => {
  const withStdin = async <T>(chunks: Buffer[], run: () => Promise<T>): Promise<T> => {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
    Object.defineProperty(process, 'stdin', { value: Readable.from(chunks), configurable: true })
    try {
      return await run()
    } finally {
      Object.defineProperty(process, 'stdin', stdin)
    }
  }

  it.each([
    ['empty', []],
    ['whitespace-only', [Buffer.from(' \n\t\r\n')]]
  ])('refuses %s stdin before anything is sent', async (_name, chunks) => {
    await expect(
      withStdin(chunks, () =>
        readTextOrFileFlag(new Map([['body-file', '-']]), tmpdir(), 'body', false)
      )
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing --body: stdin is empty'
    })
  })

  it.each([
    ['empty', ''],
    ['whitespace-only', '  \r\n\n'],
    ['BOM-only', '\uFEFF'],
    ['UTF-16LE BOM-only', Buffer.from('fffe', 'hex')]
  ])('refuses a blank file (%s)', async (_name, contents) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-blank-'))
    try {
      await writeFile(join(dir, 'spec.md'), contents)

      await expect(
        readTextOrFileFlag(new Map([['spec-file', 'spec.md']]), dir, 'spec', true)
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'Missing --spec: spec.md is empty'
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps an inline empty value, which clears a field', async () => {
    await expect(
      readTextOrFileFlag(new Map([['description', '']]), tmpdir(), 'description', false)
    ).resolves.toBe('')
  })
})
