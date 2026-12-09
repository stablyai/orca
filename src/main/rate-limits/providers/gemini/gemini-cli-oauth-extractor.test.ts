import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const BUNDLE =
  "const OAUTH_CLIENT_ID = 'test-client-id';\nconst OAUTH_CLIENT_SECRET = 'test-secret';\n"

// Same layout as `npm i -g @google/gemini-cli`: the shim sits beside node_modules.
async function installGemini(npmDir: string, bundle: string | null): Promise<void> {
  const packageDir = path.join(npmDir, 'node_modules', '@google', 'gemini-cli')
  await mkdir(path.join(packageDir, 'bundle'), { recursive: true })
  await writeFile(
    path.join(packageDir, 'package.json'),
    JSON.stringify({ name: '@google/gemini-cli' })
  )
  if (bundle !== null) {
    await writeFile(path.join(packageDir, 'bundle', 'chunk-1.js'), bundle)
  }
  const shim = path.join(npmDir, process.platform === 'win32' ? 'gemini.cmd' : 'gemini')
  await writeFile(shim, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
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
