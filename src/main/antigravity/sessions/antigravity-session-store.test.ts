import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAntigravityBrainDir } from '../transcripts/antigravity-brain-paths'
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
      expect((await readdir(canonical)).sort()).toEqual(['bin', 'installation_id', 'plugin_bin'])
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

  it('shares one bin across chats, keeps launchers a chat registered itself, and never empties it', async () => {
    const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-bin-')
    const sharedBin = join(canonical, 'bin')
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

    // A launcher registered before agy has its own app data folder survives that folder appearing.
    const { slotDir: earlySlot } = await prepare('chat-early')
    await writeFile(join(earlySlot, 'bin', 'early.cmd'), 'early launcher')
    await mkdir(sharedBin, { recursive: true })
    await writeFile(join(sharedBin, 'gh.cmd'), 'shared gh')
    await prepare('chat-early')
    expect(await readFile(join(sharedBin, 'early.cmd'), 'utf8')).toBe('early launcher')

    // A slot from before bin was shared holds a real folder, partly the same as the shared one.
    const slotBin = join(antigravitySessionSlotDir(dataDir, 'chat-old'), 'bin')
    await mkdir(slotBin, { recursive: true })
    await writeFile(join(slotBin, 'gh.cmd'), 'stale gh')
    await writeFile(join(slotBin, 'sheets.cmd'), 'own launcher')
    const { slotDir } = await prepare('chat-old')
    expect((await lstat(slotBin)).isSymbolicLink()).toBe(true)
    expect((await readdir(slotDir)).filter((name) => name.endsWith('.old'))).toEqual([])
    await prepare('chat-new')

    const expectSharedBinIntact = async () => {
      expect((await readdir(sharedBin)).sort()).toEqual(['early.cmd', 'gh.cmd', 'sheets.cmd'])
      expect(await readFile(join(sharedBin, 'gh.cmd'), 'utf8')).toBe('shared gh')
      expect(await readFile(join(sharedBin, 'sheets.cmd'), 'utf8')).toBe('own launcher')
    }
    await expectSharedBinIntact()
    await stripAntigravitySessionSlotDir(slotDir, userHome, dataDir)
    expect((await lstat(slotBin)).isSymbolicLink()).toBe(true)
    await deleteAntigravitySessionSlot(dataDir, 'chat-old', { userHome })
    await expect(lstat(slotDir)).rejects.toMatchObject({ code: 'ENOENT' })
    await expectSharedBinIntact()
    const otherSlotBin = join(antigravitySessionSlotDir(dataDir, 'chat-new'), 'bin')
    expect(await readFile(join(otherSlotBin, 'gh.cmd'), 'utf8')).toBe('shared gh')
  })
})
