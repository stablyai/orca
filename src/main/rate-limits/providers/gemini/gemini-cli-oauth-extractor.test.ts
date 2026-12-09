import type * as childProcess from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const realPlatform = process.platform
const BUNDLE =
  "const OAUTH_CLIENT_ID = 'test-client-id';\nconst OAUTH_CLIENT_SECRET = 'test-secret';\n"

// Same layout as `npm i -g @google/gemini-cli`: the shim sits beside node_modules.
async function installGemini(
  npmDir: string,
  bundle: string | null,
  shimName = process.platform === 'win32' ? 'gemini.cmd' : 'gemini'
): Promise<void> {
  const packageDir = path.join(npmDir, 'node_modules', '@google', 'gemini-cli')
  await mkdir(path.join(packageDir, 'bundle'), { recursive: true })
  await writeFile(
    path.join(packageDir, 'package.json'),
    JSON.stringify({ name: '@google/gemini-cli' })
  )
  if (bundle !== null) {
    await writeFile(path.join(packageDir, 'bundle', 'chunk-1.js'), bundle)
  }
  const shim = path.join(npmDir, shimName)
  await writeFile(shim, shimName.endsWith('.cmd') ? '@echo off\r\n' : '#!/bin/sh\n')
  await chmod(shim, 0o755)
}

describe('extractOAuthClientCredentials', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'gemini-extractor-'))
    // The extractor remembers its first answer, so each test loads a fresh copy.
    vi.resetModules()
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  // The host PATH stays behind the fixture folders, like a real user PATH.
  async function extract(pathDirs: string[], { hostPath = true } = {}) {
    vi.stubEnv('PATH', [...pathDirs, ...(hostPath ? [process.env.PATH] : [])].join(path.delimiter))
    const { extractOAuthClientCredentials } = await import('./gemini-cli-oauth-extractor')
    return extractOAuthClientCredentials()
  }

  // where.exe prints the OEM code page, which garbled Cyrillic and CJK folders on Windows.
  it.each(['Ivan', 'Иван', '日本語'])(
    'finds the client when the shim is in a %s folder',
    async (name) => {
      const npmDir = path.join(root, name, 'npm')
      await installGemini(npmDir, BUNDLE)

      expect(await extract([npmDir])).toEqual({
        clientId: 'test-client-id',
        clientSecret: 'test-secret'
      })
    }
  )

  it('takes the first gemini on PATH', async () => {
    const first = path.join(root, 'Иван', 'npm')
    const second = path.join(root, 'second', 'npm')
    await installGemini(first, BUNDLE)
    await installGemini(second, BUNDLE.replace('test-client-id', 'other-client-id'))

    expect(await extract([first, second])).toEqual({
      clientId: 'test-client-id',
      clientSecret: 'test-secret'
    })
  })

  it('returns null when the install on PATH has no OAuth client', async () => {
    const npmDir = path.join(root, 'Иван', 'npm')
    await installGemini(npmDir, null)

    expect(await extract([npmDir])).toBeNull()
  })

  // Fixed system locations that stand in for PATH on macOS and Linux
  const systemInstall = ['/usr/local/bin/gemini', '/opt/homebrew/bin/gemini'].some((p) =>
    existsSync(p)
  )
  it.skipIf(systemInstall)('returns null when gemini is not installed', async () => {
    const empty = path.join(root, 'Иван', 'npm')
    await mkdir(empty, { recursive: true })

    expect(await extract([empty], { hostPath: false })).toBeNull()
  })
})

// Windows on any host: the lookup must not depend on a process that prints in the OEM code page.
describe('extractOAuthClientCredentials on win32', () => {
  let root = ''
  let folder = ''
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'gemini-extractor-win-'))
    vi.resetModules()
    vi.stubEnv('PATHEXT', '.cmd')
    // Stands in for where.exe: the path comes out as cp866 bytes, which Node decodes as UTF-8.
    const cp866Ivan = Buffer.from([0x88, 0xa2, 0xa0, 0xad])
    vi.doMock('node:child_process', async (importOriginal) => {
      const original = await importOriginal<typeof childProcess>()
      const execFile = Object.assign(() => {}, {
        [promisify.custom]: async () => {
          const lookedUp = path.join(root, folder, 'npm', 'gemini.cmd')
          const bytes = Buffer.concat(
            lookedUp
              .split('Иван')
              .flatMap((part, i) => [...(i ? [cp866Ivan] : []), Buffer.from(part)])
          )
          return { stdout: `${bytes.toString('utf-8')}\r\n`, stderr: '' }
        }
      })
      return { ...original, execFile }
    })
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })
  afterEach(async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    vi.doUnmock('node:child_process')
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it.each(['Ivan', 'Иван'])('finds the client when gemini.cmd is in a %s folder', async (name) => {
    folder = name
    const npmDir = path.join(root, name, 'npm')
    await installGemini(npmDir, BUNDLE, 'gemini.cmd')
    vi.stubEnv('PATH', `${npmDir};${process.env.PATH}`)
    const { extractOAuthClientCredentials } = await import('./gemini-cli-oauth-extractor')

    expect(await extractOAuthClientCredentials()).toEqual({
      clientId: 'test-client-id',
      clientSecret: 'test-secret'
    })
  })
})
