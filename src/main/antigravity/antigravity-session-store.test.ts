import { lstat, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAntigravityBrainDir } from './antigravity-brain-paths'
import {
  antigravityCanonicalAppDataDir,
  antigravitySessionSlotDir,
  deleteAntigravitySessionSlot,
  prepareAntigravitySessionStore,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'

const dirs: string[] = []
const makeRoot = async (prefix: string) => {
  const root = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(root)
  const [dataDir, userHome] = [join(root, 'orca-data'), join(root, 'home')]
  const geminiDir = join(userHome, '.gemini')
  return {
    dataDir,
    userHome,
    geminiDir,
    canonical: antigravityCanonicalAppDataDir(geminiDir, false)
  }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('antigravity per-chat session store', () => {
  it('isolates slots, links shared creds, preserves keyring mtime, and deletes safely', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-slot-')
    const slotA = resolveAntigravitySessionSlot(dataDir, 'chat-a', geminiDir)
    expect(slotA.slotDir).toBe(antigravitySessionSlotDir(dataDir, 'chat-a'))
    expect(slotA.slotDir).not.toBe(
      resolveAntigravitySessionSlot(dataDir, 'chat-b', geminiDir).slotDir
    )
    expect(
      resolveAntigravityBrainDir({
        args: ['acp', '--app-data-dir', slotA.appDataArg],
        env: { HOME: userHome, GEMINI_HOME: '/ignored/path' }
      })
    ).toBe(join(slotA.slotDir, 'brain'))
    await mkdir(join(canonical, 'plugin_data'), { recursive: true })
    await mkdir(join(canonical, 'cache'), { recursive: true })
    await writeFile(join(canonical, 'plugin_data', 'state.json'), '{"ok":true}')
    await writeFile(join(canonical, 'mcp_oauth_tokens.json'), '{"srv":"tok1"}')
    await writeFile(join(canonical, 'settings.json'), '{"toolPermission":"always-proceed"}')
    await writeFile(join(canonical, 'antigravity-oauth-token'), '{"access_token":"abc"}')
    const marker = join(canonical, 'cache', 'antigravity-keyring-unavailable')
    const expired = new Date('2025-01-01T00:00:00.000Z')
    await writeFile(marker, '1')
    await utimes(marker, expired, expired)

    const { slotDir } = await prepareAntigravitySessionStore({
      dataDirectory: dataDir,
      sessionId: 'chat-a',
      geminiDir,
      canonicalAppDataDir: canonical,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false
    })
    expect((await lstat(join(slotDir, 'plugin_data'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(slotDir, 'mcp_oauth_tokens.json'), 'utf8')).toBe('{"srv":"tok1"}')
    expect((await lstat(join(slotDir, 'antigravity-oauth-token'))).isSymbolicLink()).toBe(false)
    expect(
      Math.trunc((await stat(join(slotDir, 'cache', 'antigravity-keyring-unavailable'))).mtimeMs)
    ).toBe(Math.trunc(expired.getTime()))

    await deleteAntigravitySessionSlot(dataDir, 'chat-a', { userHome })
    await expect(lstat(slotDir)).rejects.toThrow()
    expect(await readFile(join(canonical, 'plugin_data', 'state.json'), 'utf8')).toBe('{"ok":true}')
    expect(await readFile(join(canonical, 'mcp_oauth_tokens.json'), 'utf8')).toBe('{"srv":"tok1"}')
  })

  it('re-stages uncommitted migration on retry, guards concurrent writes, and respects cancel', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-mig-')
    const convId = 'f4a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const childId = 'a1b2c3d4-6007-4ca0-8b42-e3223c31ac7b'
    await mkdir(join(canonical, 'conversations'), { recursive: true })
    await mkdir(join(canonical, 'brain', convId, '.system_generated', 'subagents'), {
      recursive: true
    })
    await mkdir(join(canonical, 'brain', childId), { recursive: true })
    const srcDb = join(canonical, 'conversations', `${convId}.db`)
    await writeFile(srcDb, 'v1')
    await writeFile(
      join(canonical, 'brain', convId, '.system_generated', 'subagents', `${childId}.json`),
      '{}'
    )
    await writeFile(join(canonical, 'brain', childId, 'child.txt'), 'child-brain')

    const base = {
      dataDirectory: dataDir,
      geminiDir,
      canonicalAppDataDir: canonical,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false,
      resumeNativeId: convId
    }
    // 1. Cancelled migration stops before copying subagents.
    let checks = 0
    await expect(
      prepareAntigravitySessionStore({
        ...base,
        sessionId: 'chat-cancel',
        assertCurrent: () => {
          if (++checks >= 3) {
            throw new Error('cancelled')
          }
        }
      })
    ).rejects.toThrow('cancelled')
    await expect(
      lstat(
        join(antigravitySessionSlotDir(dataDir, 'chat-cancel'), 'conversations', `${convId}.db`)
      )
    ).rejects.toThrow()

    // 2. Uncommitted attempt leaves .migrating so retry re-stages newer canonical content & commits.
    const first = await prepareAntigravitySessionStore({ ...base, sessionId: 'chat-retry' })
    expect(first.commitMigration).toBeDefined()
    expect(await readFile(join(first.slotDir, 'conversations', `${convId}.db`), 'utf8')).toBe('v1')
    await writeFile(srcDb, 'v2-from-terminal')
    const second = await prepareAntigravitySessionStore({ ...base, sessionId: 'chat-retry' })
    expect(second.commitMigration).toBeDefined()
    expect(await readFile(join(second.slotDir, 'conversations', `${convId}.db`), 'utf8')).toBe(
      'v2-from-terminal'
    )
    await second.commitMigration!()
    await expect(lstat(srcDb)).rejects.toThrow()
    expect(
      (await prepareAntigravitySessionStore({ ...base, sessionId: 'chat-retry' })).commitMigration
    ).toBeUndefined()

    // 3. Concurrent write to canonical between stage and commit prevents deleting canonical.
    const conv2 = 'b4a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const srcDb2 = join(canonical, 'conversations', `${conv2}.db`)
    await writeFile(srcDb2, 'turn-1-2')
    const staged = await prepareAntigravitySessionStore({
      ...base,
      sessionId: 'chat-race',
      resumeNativeId: conv2
    })
    await writeFile(join(canonical, 'conversations', `${conv2}.db-wal`), 'turn-3-wal')
    await staged.commitMigration!()
    expect(await readFile(srcDb2, 'utf8')).toBe('turn-1-2')
    expect(await readFile(join(canonical, 'conversations', `${conv2}.db-wal`), 'utf8')).toBe(
      'turn-3-wal'
    )
  })
})
