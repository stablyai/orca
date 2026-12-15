import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as macOSCredentials from './native-macos-credentials'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { resolveAntigravityBrainDir } from './antigravity-brain-paths'
import { prepareAntigravityCopySlot } from './antigravity-session-store-hooks'
import { findAntigravitySessionTranscript } from './antigravity-transcript-import'
import {
  antigravityCanonicalAppDataDir,
  antigravitySessionSlotDir,
  prepareAntigravitySessionStore,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'
import {
  deleteAntigravitySessionSlot,
  stripAntigravitySessionSlotDir
} from './antigravity-session-slot-cleanup'

const dirs: string[] = []
const makeRoot = async (prefix: string) => {
  const root = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(root)
  const [dataDir, userHome] = [join(root, 'orca-data'), join(root, 'home')]
  const geminiDir = join(userHome, '.gemini')
  return {
    root,
    dataDir,
    userHome,
    geminiDir,
    canonical: antigravityCanonicalAppDataDir(geminiDir, false)
  }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

// Creating symlinks on Windows needs a privilege test hosts may lack.
const installationIdPlatforms =
  process.platform === 'win32' ? (['win32'] as const) : (['darwin', 'win32'] as const)

describe('antigravity per-chat session store', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps a chat timeout across restarts only while its file login can cover a locked keychain',
    async () => {
      using _clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 15, 12))
      using _platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-keyring-')
      using presence = vi
        .spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresence')
        .mockResolvedValue('locked')
      const prepare = () =>
        prepareAntigravitySessionStore({
          dataDirectory: dataDir,
          sessionId: 'chat',
          geminiDir,
          canonicalAppDataDir: canonical,
          isOrcaOwnedHome: false,
          userHome,
          isGoogleLogin: true,
          env: {},
          clearOverrideAuthState: false
        })
      await mkdir(canonical, { recursive: true })
      const token = join(canonical, 'antigravity-oauth-token')
      await writeFile(token, '{"account":"example"}')
      const old = new Date('2026-01-15T10:00:00Z')
      await utimes(token, old, old)
      const { slotDir } = await prepare()
      const marker = join(slotDir, 'cache', 'antigravity-keyring-unavailable')
      await mkdir(join(slotDir, 'cache'), { recursive: true })
      const stamp = async (time = new Date('2026-01-15T11:59:00Z')) => {
        await writeFile(marker, '')
        await utimes(marker, time, time)
      }
      await stamp()
      await stripAntigravitySessionSlotDir(slotDir, userHome)
      await prepare()
      expect((await stat(marker)).mtime.toISOString()).toBe('2026-01-15T11:59:00.000Z')
      const shared = join(canonical, 'cache', 'antigravity-keyring-unavailable')
      await expect(stat(shared)).rejects.toMatchObject({ code: 'ENOENT' })

      presence.mockResolvedValue('present')
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      presence.mockResolvedValue('locked')
      await stamp(old)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      await stamp()
      const changed = new Date('2026-01-15T11:59:30Z')
      await utimes(token, changed, changed)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      await stamp()
      await rm(token)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it('copies only the login slot agy reads on a file-store host, with its flag, and never leaves the other slot behind', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-unified-slot-')
    await mkdir(canonical, { recursive: true })
    const prepare = () =>
      prepareAntigravitySessionStore({
        dataDirectory: dataDir,
        sessionId: 'chat-unified',
        geminiDir,
        canonicalAppDataDir: canonical,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: true,
        env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
        clearOverrideAuthState: false
      })
    const slotFiles = async () =>
      (await readdir(antigravitySessionSlotDir(dataDir, 'chat-unified')))
        .filter((name) => name.startsWith('antigravity-oauth-token'))
        .sort()
    await writeFile(join(canonical, 'antigravity-oauth-token'), '{"account":"legacy"}')
    await writeFile(join(canonical, 'antigravity-oauth-token-unified'), '{"account":"unified"}')

    // An orphaned unified login is never copied while agy's flag selects legacy.
    const { slotDir } = await prepare()
    expect(await slotFiles()).toEqual(['antigravity-oauth-token'])

    // The legacy copy never starts a chat once the flag moved to a unified login agy is mid-write.
    await writeFile(join(canonical, 'antigravity-oauth-token-unified-session'), '')
    await writeFile(join(canonical, 'antigravity-oauth-token-unified'), '{"account":')
    await expect(prepare()).rejects.toThrow('switching accounts')
    await writeFile(join(canonical, 'antigravity-oauth-token-unified'), '{"account":"unified"}')
    await prepare()
    expect(await slotFiles()).toEqual([
      'antigravity-oauth-token-unified',
      'antigravity-oauth-token-unified-session'
    ])
    expect(await readFile(join(slotDir, 'antigravity-oauth-token-unified'), 'utf8')).toBe(
      '{"account":"unified"}'
    )

    await rm(join(canonical, 'antigravity-oauth-token-unified-session'))
    await prepare()
    expect(await slotFiles()).toEqual(['antigravity-oauth-token'])

    // An unchanged copy still clears a stale flag and the other slot's login.
    await writeFile(join(slotDir, 'antigravity-oauth-token-unified'), '{"account":"stale"}')
    await writeFile(join(slotDir, 'antigravity-oauth-token-unified-session'), '')
    await prepare()
    expect(await slotFiles()).toEqual(['antigravity-oauth-token'])
    expect(await readFile(join(slotDir, 'antigravity-oauth-token'), 'utf8')).toBe(
      '{"account":"legacy"}'
    )

    // An unreadable flag blocks launch rather than keeping the prior slot's login copy.
    if (process.platform !== 'win32') {
      const brokenFlag = join(canonical, 'antigravity-oauth-token-unified-session')
      await symlink(brokenFlag, brokenFlag)
      await expect(prepare()).rejects.toThrow('switching accounts')
      await rm(brokenFlag)
    }
  })

  it('strips a closed slot holding only a unified login down to its conversations', async () => {
    const { root } = await makeRoot('orca-agy-unified-strip-')
    const slot = join(root, 'slot')
    await mkdir(join(slot, 'conversations'), { recursive: true })
    const login = [
      'antigravity-oauth-token-unified',
      'antigravity-oauth-token-unified.1-a.tmp',
      'antigravity-oauth-token-unified-session'
    ]
    for (const name of [...login, join('conversations', 'c.db')]) {
      await writeFile(join(slot, name), '{}')
    }

    expect(await stripAntigravitySessionSlotDir(slot)).toBe(true)
    expect(await readdir(slot)).toEqual(['conversations'])
  })

  it('isolates slots, dereferences symlinked settings, preserves keyring mtime and slot MCP tokens, and deletes safely', async () => {
    const { root, dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-slot-')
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
    const externalSettings = join(root, 'nix-settings.json')
    if (process.platform !== 'win32') {
      await writeFile(externalSettings, '{"toolPermission":"always-proceed"}')
      await chmod(externalSettings, 0o444)
      await symlink(externalSettings, join(canonical, 'settings.json'))
    } else {
      await writeFile(join(canonical, 'settings.json'), '{"toolPermission":"always-proceed"}')
    }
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
    expect((await lstat(join(slotDir, 'settings.json'))).isFile()).toBe(true)
    expect((await lstat(join(slotDir, 'settings.json'))).isSymbolicLink()).toBe(false)
    if (process.platform !== 'win32') {
      expect((await stat(externalSettings)).mode & 0o777).toBe(0o444)
    }
    expect((await lstat(join(slotDir, 'antigravity-oauth-token'))).isSymbolicLink()).toBe(false)
    expect(
      Math.trunc((await stat(join(slotDir, 'cache', 'antigravity-keyring-unavailable'))).mtimeMs)
    ).toBe(Math.trunc(expired.getTime()))

    // Missing canonical mcp_oauth_tokens.json never wipes an existing slot-local file.
    await rm(join(canonical, 'mcp_oauth_tokens.json'))
    const slotLocalMcp = join(
      antigravitySessionSlotDir(dataDir, 'chat-local-mcp'),
      'mcp_oauth_tokens.json'
    )
    await mkdir(antigravitySessionSlotDir(dataDir, 'chat-local-mcp'), { recursive: true })
    await writeFile(slotLocalMcp, '{"local":"kept"}')
    await prepareAntigravitySessionStore({
      dataDirectory: dataDir,
      sessionId: 'chat-local-mcp',
      geminiDir,
      canonicalAppDataDir: canonical,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false
    })
    expect(await readFile(slotLocalMcp, 'utf8')).toBe('{"local":"kept"}')

    await deleteAntigravitySessionSlot(dataDir, 'chat-a', { userHome })
    await expect(lstat(slotDir)).rejects.toThrow()
    expect(await readFile(join(canonical, 'plugin_data', 'state.json'), 'utf8')).toBe('{"ok":true}')
  })

  it('keeps the MCP tool cache per slot and unlinks one shared by an earlier build', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-mcp-cache-')
    const canonicalTool = join(canonical, 'mcp', 'srv', 'tool.json')
    await mkdir(join(canonical, 'mcp', 'srv'), { recursive: true })
    await mkdir(join(canonical, 'skills'), { recursive: true })
    await writeFile(canonicalTool, '{"name":"tool"}')
    const legacySlot = antigravitySessionSlotDir(dataDir, 'chat-legacy')
    await mkdir(legacySlot, { recursive: true })
    await symlink(join(canonical, 'mcp'), join(legacySlot, 'mcp'), 'junction')
    for (const sessionId of ['chat-legacy', 'chat-new']) {
      const { slotDir } = await prepareAntigravitySessionStore({
        dataDirectory: dataDir,
        sessionId,
        geminiDir,
        canonicalAppDataDir: canonical,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: true,
        clearOverrideAuthState: false
      })
      await expect(lstat(join(slotDir, 'mcp'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await lstat(join(slotDir, 'skills'))).isSymbolicLink()).toBe(true)
    }
    expect(await readFile(canonicalTool, 'utf8')).toBe('{"name":"tool"}')
  })

  it.each(installationIdPlatforms)(
    'links every slot to the home installation_id, seeding one only in an existing home (%s)',
    async (platform) => {
      const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-install-id-')
      const prepare = (sessionId: string) =>
        prepareAntigravitySessionStore({
          dataDirectory: dataDir,
          sessionId,
          geminiDir,
          canonicalAppDataDir: canonical,
          isOrcaOwnedHome: false,
          userHome,
          isGoogleLogin: true,
          clearOverrideAuthState: false,
          platform
        })
      const homeId = join(canonical, 'installation_id')
      const expectLinked = async (sessionId: string) => {
        const slotId = join(antigravitySessionSlotDir(dataDir, sessionId), 'installation_id')
        const [slot, home] = await Promise.all([lstat(slotId), stat(homeId)])
        if (platform === 'win32') {
          expect(slot.isFile()).toBe(true)
          expect(slot.ino).toBe(home.ino)
        } else {
          expect(slot.isSymbolicLink()).toBe(true)
          expect(await readlink(slotId)).toBe(homeId)
        }
      }

      // Creating agy's own folder would later make every slot share MCP tokens through it.
      await prepare('chat-first')
      await expect(stat(canonical)).rejects.toMatchObject({ code: 'ENOENT' })

      await mkdir(canonical, { recursive: true })
      await prepare('chat-a')
      // The seed matches the format agy writes: 36 bytes, no newline.
      const seeded = await readFile(homeId, 'utf8')
      expect(seeded).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      )
      await expectLinked('chat-a')

      // A slot that generated its own id under an earlier build joins the home's id.
      const legacySlot = antigravitySessionSlotDir(dataDir, 'chat-legacy')
      await mkdir(legacySlot, { recursive: true })
      await writeFile(join(legacySlot, 'installation_id'), '11111111-2222-4333-8444-555555555555')
      await prepare('chat-legacy')
      await expectLinked('chat-legacy')
      expect(await readFile(homeId, 'utf8')).toBe(seeded)
    }
  )

  it.each(installationIdPlatforms)(
    'links concurrent first slots in a fresh home to one seeded installation_id (%s)',
    async (platform) => {
      const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-install-race-')
      await mkdir(canonical, { recursive: true })
      const sessionIds = Array.from({ length: 10 }, (_, i) => `chat-${i}`)
      await Promise.all(
        sessionIds.map((sessionId) =>
          prepareAntigravitySessionStore({
            dataDirectory: dataDir,
            sessionId,
            geminiDir,
            canonicalAppDataDir: canonical,
            isOrcaOwnedHome: false,
            userHome,
            isGoogleLogin: true,
            clearOverrideAuthState: false,
            platform
          })
        )
      )
      const homeId = join(canonical, 'installation_id')
      const home = await stat(homeId)
      for (const sessionId of sessionIds) {
        const slotId = join(antigravitySessionSlotDir(dataDir, sessionId), 'installation_id')
        expect((await stat(slotId)).ino).toBe(home.ino)
      }
      expect((await readdir(canonical)).sort()).toEqual(['installation_id', 'plugin_bin'])
    }
  )

  it('re-stages uncommitted migration on retry, copies swarm/subagent brains, guards concurrent DB/brain writes, and respects cancel', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-mig-')
    const convId = 'f4a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const childId = 'a1b2c3d4-6007-4ca0-8b42-e3223c31ac7b'
    const swarmId = 'c1d2e3f4-6007-4ca0-8b42-e3223c31ac7b'
    await mkdir(join(canonical, 'conversations'), { recursive: true })
    await mkdir(join(canonical, 'brain', convId, '.system_generated', 'subagents'), {
      recursive: true
    })
    await mkdir(join(canonical, 'brain', convId, '.system_generated', 'swarm'), {
      recursive: true
    })
    await mkdir(join(canonical, 'brain', childId), { recursive: true })
    await mkdir(join(canonical, 'brain', swarmId), { recursive: true })
    const srcDb = join(canonical, 'conversations', `${convId}.db`)
    await writeFile(srcDb, 'v1')
    await writeFile(
      join(canonical, 'brain', convId, '.system_generated', 'subagents', `${childId}.json`),
      '{}'
    )
    await writeFile(
      join(canonical, 'brain', convId, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({ members: { worker: { conversation_id: swarmId, role: 'worker' } } })
    )
    await writeFile(join(canonical, 'brain', childId, 'child.txt'), 'child-brain')
    await writeFile(join(canonical, 'brain', swarmId, 'swarm.txt'), 'swarm-brain')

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
    // 1. Cancelled migration stops before staging DB and never resurrects stale brain files on retry.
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
    const cancelSlot = antigravitySessionSlotDir(dataDir, 'chat-cancel')
    await expect(lstat(join(cancelSlot, 'conversations', `${convId}.db`))).rejects.toThrow()
    await mkdir(join(cancelSlot, 'brain', convId), { recursive: true })
    await writeFile(join(cancelSlot, 'brain', convId, 'stale.txt'), 'old')
    const retried = await prepareAntigravitySessionStore({ ...base, sessionId: 'chat-cancel' })
    await expect(lstat(join(retried.slotDir, 'brain', convId, 'stale.txt'))).rejects.toThrow()

    // 2. Uncommitted attempt leaves .migrating; cancelled commit preserves canonical & marker; retry commits cleanly.
    let cancelCommit = false
    const first = await prepareAntigravitySessionStore({
      ...base,
      sessionId: 'chat-retry',
      assertCurrent: () => {
        if (cancelCommit) {
          throw new Error('commit-cancelled')
        }
      }
    })
    expect(first.commitMigration).toBeDefined()
    expect(await readFile(join(first.slotDir, 'brain', swarmId, 'swarm.txt'), 'utf8')).toBe(
      'swarm-brain'
    )
    cancelCommit = true
    await expect(first.commitMigration!()).rejects.toThrow('commit-cancelled')
    expect(await readFile(srcDb, 'utf8')).toBe('v1')
    await writeFile(srcDb, 'v2-from-terminal')
    const second = await prepareAntigravitySessionStore({ ...base, sessionId: 'chat-retry' })
    expect(await readFile(join(second.slotDir, 'conversations', `${convId}.db`), 'utf8')).toBe(
      'v2-from-terminal'
    )
    await second.commitMigration!()
    await expect(lstat(srcDb)).rejects.toThrow()
    expect(
      (await prepareAntigravitySessionStore({ ...base, sessionId: 'chat-retry' })).commitMigration
    ).toBeUndefined()

    // 3. Concurrent DB WAL write or late brain artifact prevents deleting modified canonical source.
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

    const conv3 = 'd4a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const srcDb3 = join(canonical, 'conversations', `${conv3}.db`)
    const lateBrain = join(canonical, 'brain', conv3, 'late.txt')
    await mkdir(join(canonical, 'brain', conv3), { recursive: true })
    await writeFile(srcDb3, 'db-3')
    await writeFile(join(canonical, 'brain', conv3, 'early.txt'), 'early')
    const staged3 = await prepareAntigravitySessionStore({
      ...base,
      sessionId: 'chat-brain-race',
      resumeNativeId: conv3
    })
    await writeFile(lateBrain, 'late-artifact')
    await staged3.commitMigration!()
    expect(await readFile(lateBrain, 'utf8')).toBe('late-artifact')
  })

  it('discards uncommitted staged migrations on replacement and sweeps stale .migrating markers on next launch', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-discard-')
    const convA = 'e1a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const subA = 'e2a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const convB = 'e3a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const convActive = 'e4a656b3-6007-4ca0-8b42-e3223c31ac7b'
    await mkdir(join(canonical, 'conversations'), { recursive: true })
    await mkdir(join(canonical, 'brain', convA, '.system_generated', 'subagents'), {
      recursive: true
    })
    await mkdir(join(canonical, 'brain', subA), { recursive: true })
    await writeFile(join(canonical, 'conversations', `${convA}.db`), 'canon-a')
    await writeFile(join(canonical, 'conversations', `${convA}.db-wal`), 'wal-a')
    await writeFile(
      join(canonical, 'brain', convA, '.system_generated', 'subagents', `${subA}.json`),
      '{}'
    )
    await writeFile(join(canonical, 'brain', subA, 'note.txt'), 'sub-a')

    const base = {
      dataDirectory: dataDir,
      sessionId: 'chat-replaced',
      geminiDir,
      canonicalAppDataDir: canonical,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false
    }
    let cancelled = false
    const stagedA = await prepareAntigravitySessionStore({
      ...base,
      resumeNativeId: convA,
      assertCurrent: () => {
        if (cancelled) {
          throw new Error('cancelled')
        }
      }
    })
    expect(await readFile(join(stagedA.slotDir, 'conversations', `${convA}.db`), 'utf8')).toBe(
      'canon-a'
    )
    expect(
      await lstat(join(stagedA.slotDir, 'conversations', `${convA}.db.migrating`))
    ).toBeTruthy()
    // Cancelled discard leaves staged files untouched.
    cancelled = true
    await expect(stagedA.discardMigration!()).rejects.toThrow('cancelled')
    expect(await readFile(join(stagedA.slotDir, 'conversations', `${convA}.db`), 'utf8')).toBe(
      'canon-a'
    )
    // Active discard removes only convA's own staged DB/marker/brain and preserves shared child brains.
    cancelled = false
    await stagedA.discardMigration!()
    await expect(lstat(join(stagedA.slotDir, 'conversations', `${convA}.db`))).rejects.toThrow()
    await expect(lstat(join(stagedA.slotDir, 'conversations', `${convA}.db-wal`))).rejects.toThrow()
    await expect(
      lstat(join(stagedA.slotDir, 'conversations', `${convA}.db.migrating`))
    ).rejects.toThrow()
    await expect(lstat(join(stagedA.slotDir, 'brain', convA))).rejects.toThrow()
    expect(await readFile(join(stagedA.slotDir, 'brain', subA, 'note.txt'), 'utf8')).toBe('sub-a')
    expect(await readFile(join(canonical, 'conversations', `${convA}.db`), 'utf8')).toBe('canon-a')

    // Stale marker left by an earlier build (never committed/discarded) is swept when the slot
    // next launches with a different native id, preserving the active DB and any shared child brains.
    await mkdir(join(canonical, 'brain', convB, '.system_generated', 'subagents'), {
      recursive: true
    })
    await writeFile(join(canonical, 'conversations', `${convB}.db`), 'canon-b')
    await writeFile(join(canonical, 'brain', convB, 'note.txt'), 'brain-b')
    await writeFile(
      join(canonical, 'brain', convB, '.system_generated', 'subagents', `${subA}.json`),
      '{}'
    )
    const leaked = await prepareAntigravitySessionStore({ ...base, resumeNativeId: convB })
    await writeFile(join(leaked.slotDir, 'conversations', `${convActive}.db`), 'live-replacement')
    await prepareAntigravitySessionStore({ ...base, resumeNativeId: convActive })
    await expect(lstat(join(leaked.slotDir, 'conversations', `${convB}.db`))).rejects.toThrow()
    await expect(
      lstat(join(leaked.slotDir, 'conversations', `${convB}.db.migrating`))
    ).rejects.toThrow()
    await expect(lstat(join(leaked.slotDir, 'brain', convB))).rejects.toThrow()
    expect(await readFile(join(leaked.slotDir, 'brain', subA, 'note.txt'), 'utf8')).toBe('sub-a')
    expect(await readFile(join(leaked.slotDir, 'conversations', `${convActive}.db`), 'utf8')).toBe(
      'live-replacement'
    )
    expect(await readFile(join(canonical, 'conversations', `${convB}.db`), 'utf8')).toBe('canon-b')
  })

  it('wires unpooled ANTIGRAVITY_LAUNCH_SPEC slots, last-flag brain dir, and isolated fork/CLI copy', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-fork-')
    expect('sharedServer' in ANTIGRAVITY_LAUNCH_SPEC).toBe(false)
    expect('sharedToolProcess' in ANTIGRAVITY_LAUNCH_SPEC).toBe(false)

    // Go flag semantics: last --app-data-dir wins when Orca-home args precede per-chat slot args.
    const testEnv = { HOME: userHome, USERPROFILE: userHome }
    const wrapperHome = join(userHome, 'wrapper', 'home')
    const wrapperEnv = { HOME: wrapperHome, USERPROFILE: wrapperHome }
    const slotArgs = await ANTIGRAVITY_LAUNCH_SPEC.prepareSessionStore!({
      sessionId: 'chat-parent',
      dataDirectory: dataDir,
      env: testEnv,
      assertCurrent: () => undefined
    })
    const parentSlot = antigravitySessionSlotDir(dataDir, 'chat-parent')
    expect(
      resolveAntigravityBrainDir({
        args: ['acp', '--app-data-dir', 'antigravity-acp', ...(slotArgs?.args ?? [])],
        env: testEnv
      })
    ).toBe(join(parentSlot, 'brain'))
    // An `agy` wrapper that re-exports HOME still opens the slot Orca prepared.
    expect(
      resolveAntigravityBrainDir({
        args: ['acp', ...(slotArgs?.args ?? [])],
        env: wrapperEnv
      })
    ).toBe(join(parentSlot, 'brain'))

    // Automatic account switch lookup finds transcripts stored only in the per-session slot.
    const parentConv = '11111111-6007-4ca0-8b42-e3223c31ac7b'
    const slotLogDir = join(parentSlot, 'brain', parentConv, '.system_generated', 'logs')
    await mkdir(slotLogDir, { recursive: true })
    const slotTranscript = join(slotLogDir, 'transcript_full.jsonl')
    await writeFile(slotTranscript, '{"step":1}\n')
    expect(
      await findAntigravitySessionTranscript({
        sessionId: 'chat-parent',
        providerSessionId: parentConv,
        accountHome: { variable: 'GEMINI_HOME', path: geminiDir },
        launchEnv: testEnv,
        dataDirectory: dataDir
      })
    ).toBe(slotTranscript)

    // Seed parent slot DB and fork into child slot without modifying parent slot.
    const childConv = '22222222-6007-4ca0-8b42-e3223c31ac7b'
    const cliConv = '33333333-6007-4ca0-8b42-e3223c31ac7b'
    await writeFile(join(parentSlot, 'conversations', `${parentConv}.db`), 'parent-db')

    const forkSlot = await prepareAntigravityCopySlot({
      dataDirectory: dataDir,
      sourceSessionId: 'chat-parent',
      targetSessionId: 'chat-child',
      providerSessionId: parentConv,
      geminiDir,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false
    })
    expect(
      resolveAntigravityBrainDir({
        args: ['acp', ...forkSlot.args],
        env: wrapperEnv
      })
    ).toBe(join(forkSlot.slotDir, 'brain'))
    expect(
      await readFile(join(forkSlot.slotDir, 'conversations', `${parentConv}.db`), 'utf8')
    ).toBe('parent-db')
    await writeFile(join(forkSlot.slotDir, 'conversations', `${childConv}.db`), 'child-fork-db')
    await forkSlot.finalize(childConv)
    await forkSlot.cleanup()
    await expect(
      lstat(join(forkSlot.slotDir, 'conversations', `${parentConv}.db`))
    ).rejects.toThrow()
    expect(await readFile(join(forkSlot.slotDir, 'conversations', `${childConv}.db`), 'utf8')).toBe(
      'child-fork-db'
    )
    expect(await readFile(join(parentSlot, 'conversations', `${parentConv}.db`), 'utf8')).toBe(
      'parent-db'
    )

    // CLI copy runs in temp slot, copies new DB into canonical, and deletes temp slot.
    const cliSlot = await prepareAntigravityCopySlot({
      dataDirectory: dataDir,
      sourceSessionId: 'chat-parent',
      providerSessionId: parentConv,
      geminiDir,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false
    })
    await writeFile(join(cliSlot.slotDir, 'conversations', `${cliConv}.db`), 'cli-copy-db')
    await cliSlot.finalize(cliConv)
    await cliSlot.cleanup()
    await expect(lstat(cliSlot.slotDir)).rejects.toThrow()
    expect(await readFile(join(canonical, 'conversations', `${cliConv}.db`), 'utf8')).toBe(
      'cli-copy-db'
    )

    // Uncommitted .migrating parent slot falls back to authoritative canonical DB.
    const migConv = '44444444-6007-4ca0-8b42-e3223c31ac7b'
    await writeFile(join(parentSlot, 'conversations', `${migConv}.db`), 'stale-slot-db')
    await writeFile(join(parentSlot, 'conversations', `${migConv}.db.migrating`), '1')
    await writeFile(join(canonical, 'conversations', `${migConv}.db`), 'canonical-fresh-db')
    const migFork = await prepareAntigravityCopySlot({
      dataDirectory: dataDir,
      sourceSessionId: 'chat-parent',
      targetSessionId: 'chat-mig-child',
      providerSessionId: migConv,
      geminiDir,
      isOrcaOwnedHome: false,
      userHome,
      isGoogleLogin: true,
      clearOverrideAuthState: false
    })
    expect(await readFile(join(migFork.slotDir, 'conversations', `${migConv}.db`), 'utf8')).toBe(
      'canonical-fresh-db'
    )
    // Failed fork removes staged parent DB plus any partial child DB written before abort.
    await writeFile(join(migFork.slotDir, 'conversations', `${childConv}.db`), 'orphan-child-db')
    await migFork.cleanup()
    await expect(lstat(migFork.slotDir)).rejects.toThrow()

    // ANTIGRAVITY_LAUNCH_SPEC.prepareSessionStore forwards discardMigration alongside commitMigration.
    const hooked = await ANTIGRAVITY_LAUNCH_SPEC.prepareSessionStore!({
      sessionId: 'chat-discard-hook',
      dataDirectory: dataDir,
      env: testEnv,
      resumeNativeId: migConv,
      assertCurrent: () => undefined
    })
    const hookSlot = antigravitySessionSlotDir(dataDir, 'chat-discard-hook')
    expect(typeof hooked?.commitMigration).toBe('function')
    expect(typeof hooked?.discardMigration).toBe('function')
    await hooked!.discardMigration!()
    await expect(lstat(join(hookSlot, 'conversations', `${migConv}.db`))).rejects.toThrow()
    await expect(
      lstat(join(hookSlot, 'conversations', `${migConv}.db.migrating`))
    ).rejects.toThrow()

    // Aborted copy preparation leaves no leaked slot directory or credential copy.
    await writeFile(join(canonical, 'antigravity-oauth-token'), JSON.stringify({ access: 'tok' }))
    const beforeSlots = new Set(await readdir(join(dataDir, 'agy-sessions')))
    let checks = 0
    await expect(
      prepareAntigravityCopySlot({
        dataDirectory: dataDir,
        sourceSessionId: 'chat-parent',
        providerSessionId: parentConv,
        geminiDir,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: true,
        clearOverrideAuthState: false,
        assertCurrent: () => {
          checks += 1
          if (checks >= 2) {
            throw new Error('aborted-mid-prep')
          }
        }
      })
    ).rejects.toThrow('aborted-mid-prep')
    expect(new Set(await readdir(join(dataDir, 'agy-sessions')))).toEqual(beforeSlots)
  })

  it('shares plugin_bin via Orca fallback when canonical is absent, then canonical once present, replacing legacy slot copies', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-plugin-bin-')
    const prepare = (sessionId: string) =>
      prepareAntigravitySessionStore({
        dataDirectory: dataDir,
        sessionId,
        geminiDir,
        canonicalAppDataDir: canonical,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: true,
        clearOverrideAuthState: false
      })

    // Missing canonical is never created; slots share Orca's fallback folder outside agy-sessions.
    const { slotDir: coldSlot } = await prepare('chat-no-canon')
    await expect(stat(canonical)).rejects.toMatchObject({ code: 'ENOENT' })
    const fallbackRoot = join(dataDir, 'agy-plugin-bin')
    expect((await lstat(join(coldSlot, 'plugin_bin'))).isSymbolicLink()).toBe(true)
    expect(await realpath(join(coldSlot, 'plugin_bin'))).toBe(await realpath(fallbackRoot))
    await mkdir(join(coldSlot, 'plugin_bin', 'gcalendar'), { recursive: true })
    await writeFile(join(coldSlot, 'plugin_bin', 'gcalendar', 'gcalendar'), 'fallback-bin')
    const { slotDir: secondCold } = await prepare('chat-no-canon-2')
    expect(await readFile(join(secondCold, 'plugin_bin', 'gcalendar', 'gcalendar'), 'utf8')).toBe(
      'fallback-bin'
    )

    // Once canonical exists, slots link to canonical/plugin_bin and swap out legacy real copies.
    await mkdir(canonical, { recursive: true })
    const { slotDir: firstSlot } = await prepare('chat-first')
    expect(await realpath(join(firstSlot, 'plugin_bin'))).toBe(
      await realpath(join(canonical, 'plugin_bin'))
    )
    await mkdir(join(firstSlot, 'plugin_bin', 'gcalendar'), { recursive: true })
    await writeFile(join(firstSlot, 'plugin_bin', 'gcalendar', 'gcalendar'), 'v1-bin', {
      mode: 0o755
    })

    const legacySlot = antigravitySessionSlotDir(dataDir, 'chat-legacy-pbin')
    await mkdir(join(legacySlot, 'plugin_bin', 'gcalendar'), { recursive: true })
    await writeFile(join(legacySlot, 'plugin_bin', 'gcalendar', 'gcalendar'), 'stale-slot-copy')
    await prepare('chat-legacy-pbin')
    expect((await lstat(join(legacySlot, 'plugin_bin'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(legacySlot, 'plugin_bin', 'gcalendar', 'gcalendar'), 'utf8')).toBe(
      'v1-bin'
    )
    expect((await readdir(legacySlot)).some((n) => n.startsWith('.plugin_bin.'))).toBe(false)

    // Deleting a linked slot never touches canonical plugin_bin; if canonical vanishes later,
    // prepare re-links to fallback instead of leaving a dangling symlink.
    await deleteAntigravitySessionSlot(dataDir, 'chat-first', { userHome })
    expect(await readFile(join(canonical, 'plugin_bin', 'gcalendar', 'gcalendar'), 'utf8')).toBe(
      'v1-bin'
    )
    await rm(canonical, { recursive: true, force: true })
    await prepare('chat-legacy-pbin')
    expect(await realpath(join(legacySlot, 'plugin_bin'))).toBe(await realpath(fallbackRoot))
  })

  it('guards aliased canonical plugin_bin from deletion and strips only real slot copies and swap backups at rest', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-plugin-bin-guard-')
    await mkdir(canonical, { recursive: true })
    const prepare = (sessionId: string) =>
      prepareAntigravitySessionStore({
        dataDirectory: dataDir,
        sessionId,
        geminiDir,
        canonicalAppDataDir: canonical,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: true,
        clearOverrideAuthState: false
      })

    // Data-loss & ELOOP guard: if canonical/plugin_bin resolves to or inside slot/plugin_bin,
    // prepare leaves the real directory intact instead of deleting it or creating a symlink loop.
    if (process.platform !== 'win32') {
      const aliasedSlot = antigravitySessionSlotDir(dataDir, 'chat-aliased')
      const nestedTarget = join(aliasedSlot, 'plugin_bin', 'nested')
      await mkdir(nestedTarget, { recursive: true })
      await writeFile(join(nestedTarget, 'keep'), 'precious')
      await symlink(nestedTarget, join(canonical, 'plugin_bin'))
      await prepare('chat-aliased')
      await stripAntigravitySessionSlotDir(aliasedSlot, userHome)
      expect(await stripAntigravitySessionSlotDir(aliasedSlot, userHome)).toBe(false)
      expect(await readFile(join(nestedTarget, 'keep'), 'utf8')).toBe('precious')
      await rm(join(canonical, 'plugin_bin'), { force: true })

      const emptyAliasSlot = antigravitySessionSlotDir(dataDir, 'chat-empty-aliased')
      await mkdir(join(emptyAliasSlot, 'plugin_bin'), { recursive: true })
      await symlink(join(emptyAliasSlot, 'plugin_bin'), join(canonical, 'plugin_bin'))
      await prepare('chat-empty-aliased')
      expect((await lstat(join(emptyAliasSlot, 'plugin_bin'))).isDirectory()).toBe(true)
      expect((await lstat(join(emptyAliasSlot, 'plugin_bin'))).isSymbolicLink()).toBe(false)
      await rm(join(canonical, 'plugin_bin'), { force: true })

      // Same alias protection holds for Orca-owned homes during idle strip.
      const orcaHomeCanon = join(dataDir, 'antigravity-agy-chat', 'antigravity-acp')
      await mkdir(orcaHomeCanon, { recursive: true })
      const orcaAliasedSlot = antigravitySessionSlotDir(dataDir, 'chat-orca-aliased')
      const orcaNested = join(orcaAliasedSlot, 'plugin_bin', 'nested')
      await mkdir(orcaNested, { recursive: true })
      await writeFile(join(orcaNested, 'keep'), 'orca-precious')
      await symlink(orcaNested, join(orcaHomeCanon, 'plugin_bin'))
      expect(await stripAntigravitySessionSlotDir(orcaAliasedSlot, userHome)).toBe(false)
      expect(await readFile(join(orcaNested, 'keep'), 'utf8')).toBe('orca-precious')
      await rm(join(orcaHomeCanon, 'plugin_bin'), { force: true })
    }

    // Strip at rest keeps shared symlinks (no churn) and removes real copies plus swap backups.
    const { slotDir: linkedSlot } = await prepare('chat-linked')
    await stripAntigravitySessionSlotDir(linkedSlot, userHome)
    expect(await stripAntigravitySessionSlotDir(linkedSlot, userHome)).toBe(false)
    expect((await lstat(join(linkedSlot, 'plugin_bin'))).isSymbolicLink()).toBe(true)

    const idleLegacy = antigravitySessionSlotDir(dataDir, 'chat-idle-legacy')
    await mkdir(join(idleLegacy, 'plugin_bin', 'gmail'), { recursive: true })
    await writeFile(join(idleLegacy, 'plugin_bin', 'gmail', 'gmail'), 'idle-bloat')
    await mkdir(join(idleLegacy, '.plugin_bin.999-abc.old'), { recursive: true })
    await writeFile(join(idleLegacy, '.plugin_bin.999-abc.old', 'stale'), 'leftover')
    expect(await stripAntigravitySessionSlotDir(idleLegacy, userHome)).toBe(true)
    await expect(lstat(join(idleLegacy, 'plugin_bin'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(join(idleLegacy, '.plugin_bin.999-abc.old'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await stripAntigravitySessionSlotDir(idleLegacy, userHome)).toBe(false)
  })
})
