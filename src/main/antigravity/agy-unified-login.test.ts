import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agyCredentialPresence } from './agy-credential-presence'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'
import { copyAgyLoginIntoAppDataDir, removeAgyLoginFromAppDataDir } from './agy-login-copy'
import { stripAntigravitySessionSlotDir } from './antigravity-session-slot-cleanup'

const LEGACY = 'antigravity-oauth-token'
const UNIFIED = 'antigravity-oauth-token-unified'
const MARKER = 'antigravity-oauth-token-unified-session'
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'agy-unified-login-'))
  roots.push(root)
  return root
}

/** A user home where agy keeps its file login; `legacy` adds the legacy token beside it. */
function userHomeWith(files: { legacy?: boolean; unified?: boolean; marker?: boolean }) {
  const userHome = tempDir()
  const agyDir = join(userHome, '.gemini', 'antigravity-cli')
  mkdirSync(agyDir, { recursive: true })
  if (files.legacy) {
    writeFileSync(join(agyDir, LEGACY), '{"token":"legacy"}', { mode: 0o600 })
  }
  if (files.unified) {
    writeFileSync(join(agyDir, UNIFIED), 'unified-login', { mode: 0o600 })
  }
  if (files.marker) {
    writeFileSync(join(agyDir, MARKER), '', { mode: 0o600 })
  }
  return { userHome, agyDir }
}

describe("agy's unified login in isolated homes", () => {
  it('copies the unified token and its session marker beside the legacy token', async () => {
    const { userHome } = userHomeWith({ legacy: true, unified: true, marker: true })
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true)).toBe(true)
    expect(readFileSync(join(slot, LEGACY), 'utf8')).toBe('{"token":"legacy"}')
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
    expect(readFileSync(join(slot, MARKER), 'utf8')).toBe('')
  })

  it('copies a unified-only login and never creates a marker agy does not have', async () => {
    const { userHome } = userHomeWith({ unified: true })
    const slot = tempDir()
    writeFileSync(join(slot, MARKER), '')
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true)).toBe(true)
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
    expect(existsSync(join(slot, MARKER))).toBe(false)
    expect(existsSync(join(slot, LEGACY))).toBe(false)
  })

  it('removes unified copies after sign-out and for non-Google methods', async () => {
    const signedIn = userHomeWith({ unified: true, marker: true })
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, true)).toBe(true)
    expect(existsSync(join(slot, MARKER))).toBe(true)
    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, false)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
    expect(existsSync(join(slot, MARKER))).toBe(false)

    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, true)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(true)
    rmSync(join(signedIn.agyDir, UNIFIED))
    rmSync(join(signedIn.agyDir, MARKER))
    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, true)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
    expect(existsSync(join(slot, MARKER))).toBe(false)
  })

  it('keeps a good unified copy while agy is mid-rewrite', async () => {
    const { userHome, agyDir } = userHomeWith({ unified: true, marker: true })
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true)).toBe(true)
    writeFileSync(join(agyDir, UNIFIED), '')
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true)).toBe(false)
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
  })

  it('gives discovery homes the unified token and marker', async () => {
    const { userHome } = userHomeWith({ unified: true, marker: true })
    const folder = tempDir()
    await agyDiscoveryHomeArgs(folder, join(userHome, '.gemini'))
    const target = join(folder, 'agy-home', 'antigravity-cli')
    expect(readFileSync(join(target, UNIFIED), 'utf8')).toBe('unified-login')
    expect(existsSync(join(target, MARKER))).toBe(true)
    expect(existsSync(join(target, LEGACY))).toBe(false)
  })

  it('reports a unified-only file login as present', async () => {
    const { userHome } = userHomeWith({ unified: true, marker: true })
    expect(await agyCredentialPresence(userHome, { env: { SSH_TTY: '1' } })).toBe('present')
  })

  it('strips unified copies from session slots', async () => {
    const slot = join(tempDir(), 'slot')
    mkdirSync(slot)
    writeFileSync(join(slot, UNIFIED), 'unified-login')
    writeFileSync(join(slot, MARKER), '')
    writeFileSync(join(slot, `${UNIFIED}.1-abc.tmp`), 'unified-login')
    expect(await stripAntigravitySessionSlotDir(slot)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
    expect(existsSync(join(slot, MARKER))).toBe(false)
    expect(existsSync(join(slot, `${UNIFIED}.1-abc.tmp`))).toBe(false)

    writeFileSync(join(slot, UNIFIED), 'unified-login')
    await removeAgyLoginFromAppDataDir(slot)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
  })
})
