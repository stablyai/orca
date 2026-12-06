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

describe('readTextOrFileFlag refuses a blank --<flag>-file', () => {
  const pipeToStdin = async (chunks: Buffer[], read: () => Promise<unknown>) => {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
    Object.defineProperty(process, 'stdin', { value: Readable.from(chunks), configurable: true })
    try {
      return await read()
    } finally {
      Object.defineProperty(process, 'stdin', stdin)
    }
  }

  it('refuses an empty pipe, as when the command feeding stdin failed', async () => {
    await expect(
      pipeToStdin([], () =>
        readTextOrFileFlag(new Map([['body-file', '-']]), tmpdir(), 'body', true)
      )
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing body from stdin' })
  })

  it('refuses a pipe that holds only whitespace', async () => {
    await expect(
      pipeToStdin([Buffer.from(' \r\n\t\n')], () =>
        readTextOrFileFlag(new Map([['text-file', '-']]), tmpdir(), 'text', false)
      )
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing text from stdin' })
  })

  it.each([
    ['empty', ''],
    ['whitespace-only', '  \n\n'],
    ['BOM-only', '\uFEFF']
  ])('refuses a %s file and names it', async (_name, content) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-blank-'))
    try {
      const file = join(dir, 'body.md')
      await writeFile(file, content)

      await expect(
        readTextOrFileFlag(new Map([['body-file', file]]), dir, 'body', true)
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: `Missing body: ${file} is empty`
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a body with text, and keeps its surrounding whitespace', async () => {
    const text = await pipeToStdin([Buffer.from('\nhello\n')], () =>
      readTextOrFileFlag(new Map([['body-file', '-']]), tmpdir(), 'body', true)
    )

    expect(text).toBe('\nhello\n')
  })

  it('lets a flag that clears a field read an empty file as the clear value', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-body-blank-'))
    try {
      const file = join(dir, 'description.md')
      await writeFile(file, '')

      await expect(
        readTextOrFileFlag(new Map([['description-file', file]]), dir, 'description', false, {
          allowEmpty: true
        })
      ).resolves.toBe('')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('still reads an empty inline value, which is typed on purpose', async () => {
    await expect(
      readTextOrFileFlag(new Map([['body', '']]), tmpdir(), 'body', false)
    ).resolves.toBe('')
  })
})
