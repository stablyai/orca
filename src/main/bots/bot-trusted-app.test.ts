import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { BOT_AVATAR_FILE, isUploadAvatar } from '#shared/bot-avatar'
import { BotSchema, type Bot } from '#shared/bot-types'
import { BOT_HOME_PRESET_RECEIPT_FILE, BOT_HOME_SYSTEM_FILE } from '#shared/bots/bot-trusted-app'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { getOrcaProfileDirectory } from '../orca-profiles/profile-storage-paths'
import {
  agentSessionInstructionsContext,
  recordAgentSessionBotContextKeys,
  recordAgentSessionInstructionsKey
} from '../runtime/agent-session/records/agent-session-instructions-receipt'
import { BotController } from './core/bot-controller'
import { botHomeFolder, localBotHomeFilesystem } from './workspaces/bot-home'
import { buildBotPreamble, readBotHomeFiles } from './turns/bot-preamble'
import {
  botTurnHomeUpdate,
  launchedBotTurnGiven,
  readBotTurnHomeFiles
} from './turns/bot-turn-given'
import { carriedBotTurn, unrunBotTurn, withBotTurnCarried } from './turns/bot-turn-carried'
import { BotPresetError, loadAndValidateBotPresetBundle } from './bot-preset-bundle'
import {
  TrustedAppStoreError,
  TrustedBotAppStore,
  trustedBotAppsFile
} from './bot-trusted-app-store'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Builds a structurally valid square PNG of `size x size` with real IDAT + IEND chunks. */
function makeValidSquarePng(size: number): Buffer {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.byteLength, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  // Minimal valid raw scanlines (1 filter byte + 3*size bytes per row, all zeros) compressed with zlib.
  const raw = Buffer.alloc(size * (1 + size * 3))
  const idat = deflateSync(raw)
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** Builds a CRC-valid square PNG with an empty IDAT chunk (structurally framed, undecodable). */
function makeEmptyIdatPng(size: number): Buffer {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (const byte of buf) {
      c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.byteLength, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', Buffer.alloc(0)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

async function createSamplePresetDir(
  root: string,
  options?: { avatarSize?: number; displayName?: string }
): Promise<string> {
  const dir = join(root, 'orca-preset')
  await mkdir(join(dir, 'workers'), { recursive: true })
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        presetId: 'acme.assistant',
        version: '1.0.0',
        displayName: options?.displayName ?? 'Acme Project Bot',
        enabledByDefault: false,
        avatar: 'avatar.png',
        soul: 'SOUL.md',
        system: 'SYSTEM.md',
        workers: {
          planner: {
            file: 'workers/planner.md',
            scope: 'input-and-output',
            skills: ['acme-plan']
          },
          reviewer: {
            file: 'workers/reviewer.md',
            scope: 'blind-read-only',
            skills: ['acme-review']
          }
        }
      },
      null,
      2
    )
  )
  await writeFile(
    join(dir, 'SOUL.md'),
    '# Acme Project Bot\n\nYou coordinate work for this project.\n'
  )
  await writeFile(
    join(dir, 'SYSTEM.md'),
    '# System Rules\n\nStay strictly within the bound project scope.\n'
  )
  await writeFile(
    join(dir, 'workers', 'planner.md'),
    '# Planner\n\nRead approved inputs and plan next steps.\n'
  )
  await writeFile(
    join(dir, 'workers', 'reviewer.md'),
    '# Reviewer\n\nReview outputs in a clean read-only context.\n'
  )
  await writeFile(join(dir, 'avatar.png'), makeValidSquarePng(options?.avatarSize ?? 256))
  return dir
}

function makeControllerFixture(
  botsRoot: string,
  options?: {
    flushPendingOrThrowAsync?: () => Promise<void>
    notifyBotsWritten?: (c: boolean) => void
  }
) {
  let bots: Bot[] = []
  let groups: ProjectGroup[] = []
  let workspaces: FolderWorkspace[] = []
  let nextId = 1
  const store = {
    getBots: () => bots,
    getBotsIncludingPending: () => bots,
    saveBot: (...saved: Bot[]) => {
      const byId = new Map(saved.map((entry) => [entry.id, entry]))
      bots = bots.map((entry) => byId.get(entry.id) ?? entry)
      for (const entry of saved) {
        if (!bots.some((existing) => existing.id === entry.id)) {
          bots.push(entry)
        }
      }
    },
    removeBot: (target: Pick<Bot, 'id' | 'hostId'>) => {
      bots = bots.filter((entry) => entry.id !== target.id || entry.hostId !== target.hostId)
      return true
    },
    getProjectGroups: () => groups,
    createProjectGroup: (input: { name: string; parentPath: string }): ProjectGroup => {
      const created: ProjectGroup = {
        id: `pg-${nextId++}`,
        name: input.name,
        parentPath: input.parentPath,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      groups.push(created)
      return created
    },
    getFolderWorkspaces: () => workspaces,
    updateFolderWorkspace: (id: string, updates: Partial<FolderWorkspace>) => {
      workspaces = workspaces.map((entry) => (entry.id === id ? { ...entry, ...updates } : entry))
    },
    flushPendingOrThrowAsync: options?.flushPendingOrThrowAsync ?? (async () => {}),
    getSettings: () => ({ botsEnabled: true })
  }
  const controller = new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the RuntimeStore subset BotController calls
    getStore: () => store as never,
    notifyBotsWritten: options?.notifyBotsWritten ?? (() => {}),
    createFolderWorkspace: async (input): Promise<FolderWorkspace> => {
      const created: FolderWorkspace = {
        id: `fw-${nextId++}`,
        name: input.name,
        folderPath: input.folderPath,
        projectGroupId: input.projectGroupId,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1_700_000_000_000,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
      workspaces.push(created)
      return created
    },
    deleteFolderWorkspace: async (id) => {
      workspaces = workspaces.filter((entry) => entry.id !== id)
    },
    deleteBotAutomations: async () => {},
    botsRoot: () => botsRoot,
    slackIconsRoot: () => join(botsRoot, '.slack-icons'),
    shareRolesFile: () => join(botsRoot, '.share-roles.json'),
    filesystem: localBotHomeFilesystem
  })
  return { controller, store, getBots: () => bots }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('TrustedBotAppStore', () => {
  it('stores only hashed tokens, verifies namespace and preset scope, and supports rotation and revocation', async () => {
    const root = await makeTempDir('orca-trusted-store-')
    const file = trustedBotAppsFile(root)
    const store = new TrustedBotAppStore(() => file)

    const reg = await store.register({
      appId: 'acme.studio',
      displayName: 'Acme Studio',
      allowedNamespaces: ['acme:'],
      allowedPresetIds: ['acme.assistant']
    })
    expect(reg.status).toBe('registered')
    expect(reg.appToken).toMatch(/^orca_app_[0-9a-f]{64}$/)

    // Persisted file must never store raw token in plaintext.
    const rawDisk = await readFile(file, 'utf8')
    expect(rawDisk).not.toContain(reg.appToken!)
    expect(rawDisk).toContain('tokenHash')

    // Re-registering without rotateToken preserves the token and does not leak it.
    const updated = await store.register({
      appId: 'acme.studio',
      displayName: 'Acme Studio v2',
      allowedNamespaces: ['acme:'],
      allowedPresetIds: ['acme.assistant']
    })
    expect(updated.status).toBe('updated')
    expect(updated.appToken).toBeUndefined()

    // Valid call passes.
    const verified = await store.verify({
      appId: 'acme.studio',
      appToken: reg.appToken!,
      externalKey: 'acme:proj-001',
      presetId: 'acme.assistant'
    })
    expect(verified.lastExternalKey).toBe('acme:proj-001')

    // Rejects wrong token, wrong namespace, wrong preset, and unregistered app.
    await expect(
      store.verify({
        appId: 'acme.studio',
        appToken: 'orca_app_deadbeef',
        externalKey: 'acme:proj-001'
      })
    ).rejects.toMatchObject({ code: 'trusted_app_unauthorized' })

    await expect(
      store.verify({
        appId: 'acme.studio',
        appToken: reg.appToken!,
        externalKey: 'otherapp:proj-001'
      })
    ).rejects.toMatchObject({ code: 'trusted_app_scope_denied' })

    await expect(
      store.verify({
        appId: 'acme.studio',
        appToken: reg.appToken!,
        externalKey: 'acme:proj-001',
        presetId: 'other.preset'
      })
    ).rejects.toMatchObject({ code: 'trusted_app_scope_denied' })

    await expect(
      store.verify({
        appId: 'unknown.app',
        appToken: reg.appToken!,
        externalKey: 'unknown.app:1'
      })
    ).rejects.toBeInstanceOf(TrustedAppStoreError)

    // Rotating invalidates the old token and activates the new one.
    const rotated = await store.rotateToken('acme.studio')
    expect(rotated.appToken).not.toBe(reg.appToken)
    await expect(
      store.verify({
        appId: 'acme.studio',
        appToken: reg.appToken!,
        externalKey: 'acme:proj-001'
      })
    ).rejects.toMatchObject({ code: 'trusted_app_unauthorized' })
    await expect(
      store.verify({
        appId: 'acme.studio',
        appToken: rotated.appToken,
        externalKey: 'acme:proj-001'
      })
    ).resolves.toMatchObject({ appId: 'acme.studio' })

    // Revoking immediately rejects future verify calls.
    expect(await store.revoke('acme.studio')).toEqual({ revoked: true })
    await expect(
      store.verify({
        appId: 'acme.studio',
        appToken: rotated.appToken,
        externalKey: 'acme:proj-001'
      })
    ).rejects.toMatchObject({ code: 'trusted_app_not_registered' })
  })

  it('handles 64-char appIds, prototype keys like constructor, non-ENOENT read errors, and profile isolation', async () => {
    const root = await makeTempDir('orca-trusted-store-edge-')

    // 64-char appId produces a 65-char default namespace (`${appId}:`) that must persist and reload cleanly.
    const longAppId = `a${'b'.repeat(63)}`
    const storeA = new TrustedBotAppStore(() =>
      trustedBotAppsFile(getOrcaProfileDirectory('profile-a', root))
    )
    const storeB = new TrustedBotAppStore(() =>
      trustedBotAppsFile(getOrcaProfileDirectory('profile-b', root))
    )
    const longReg = await storeA.register({ appId: longAppId, displayName: 'Long App' })
    expect(longReg.status).toBe('registered')
    expect(longReg.app.allowedNamespaces).toEqual([`${longAppId}:`])
    expect(await storeA.list()).toHaveLength(1)
    await expect(
      storeA.verify({
        appId: longAppId,
        appToken: longReg.appToken!,
        externalKey: `${longAppId}:proj-1`
      })
    ).resolves.toMatchObject({ appId: longAppId })

    // Grants enrolled in profile-a must not authorize profile-b.
    await expect(
      storeB.verify({
        appId: longAppId,
        appToken: longReg.appToken!,
        externalKey: `${longAppId}:proj-1`
      })
    ).rejects.toMatchObject({ code: 'trusted_app_not_registered' })

    // Prototype property names like "constructor" must use own-property lookups and mint a token.
    const protoReg = await storeA.register({ appId: 'constructor', displayName: 'Constructor App' })
    expect(protoReg.status).toBe('registered')
    expect(protoReg.appToken).toMatch(/^orca_app_[0-9a-f]{64}$/)
    expect(await storeA.list()).toHaveLength(2)
    await expect(
      storeA.verify({
        appId: 'constructor',
        appToken: protoReg.appToken!,
        externalKey: 'constructor:p1'
      })
    ).resolves.toMatchObject({ appId: 'constructor' })

    // Non-ENOENT read errors (e.g., EISDIR when store path is a directory) must propagate instead of resetting state.
    const dirAsStore = join(root, 'not-a-file')
    await mkdir(dirAsStore, { recursive: true })
    const brokenStore = new TrustedBotAppStore(() => dirAsStore)
    await expect(
      brokenStore.register({ appId: 'acme.fail', displayName: 'Should Fail' })
    ).rejects.toThrow()
  })
})

describe('loadAndValidateBotPresetBundle', () => {
  it('loads a valid v1 preset with 256x256 PNG avatar and computes deterministic digest', async () => {
    const root = await makeTempDir('orca-preset-ok-')
    const dir = await createSamplePresetDir(root, { avatarSize: 256 })

    const bundle = await loadAndValidateBotPresetBundle(dir)
    expect(bundle.manifest.presetId).toBe('acme.assistant')
    expect(bundle.avatar).toMatchObject({ width: 256, height: 256 })
    expect(Object.keys(bundle.workers).sort()).toEqual(['planner', 'reviewer'])
    expect(bundle.digest).toMatch(/^[0-9a-f]{64}$/)

    // Matching expectedDigest passes; mismatched fails cleanly.
    const verified = await loadAndValidateBotPresetBundle(dir, { expectedDigest: bundle.digest })
    expect(verified.digest).toBe(bundle.digest)
    await expect(
      loadAndValidateBotPresetBundle(dir, { expectedDigest: '0'.repeat(64) })
    ).rejects.toMatchObject({ code: 'bot_preset_digest_mismatch' })
  })

  it('rejects damaged PNG, path traversal, missing files, and symlink escapes', async () => {
    const root = await makeTempDir('orca-preset-bad-')

    // Corrupted PNG (truncated).
    const badPngDir = await createSamplePresetDir(join(root, 'bad-png'))
    await writeFile(join(badPngDir, 'avatar.png'), Buffer.from('not-a-png'))
    await expect(loadAndValidateBotPresetBundle(badPngDir)).rejects.toMatchObject({
      code: 'bot_preset_invalid'
    })

    // Undersized PNG (64x64 < 128).
    const smallPngDir = await createSamplePresetDir(join(root, 'small-png'), { avatarSize: 64 })
    await expect(loadAndValidateBotPresetBundle(smallPngDir)).rejects.toMatchObject({
      code: 'bot_preset_invalid'
    })

    // Path traversal in manifest.json.
    const traversalDir = await createSamplePresetDir(join(root, 'traversal'))
    await writeFile(
      join(traversalDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        presetId: 'acme.assistant',
        version: '1.0.0',
        displayName: 'Escape',
        soul: '../outside.md'
      })
    )
    await expect(loadAndValidateBotPresetBundle(traversalDir)).rejects.toBeInstanceOf(
      BotPresetError
    )

    // Missing worker file.
    const missingWorkerDir = await createSamplePresetDir(join(root, 'missing-worker'))
    await rm(join(missingWorkerDir, 'workers', 'reviewer.md'))
    await expect(loadAndValidateBotPresetBundle(missingWorkerDir)).rejects.toMatchObject({
      code: 'bot_preset_invalid'
    })

    // Empty-IDAT CRC-valid PNG (57 bytes) must fail bounded PNG decoding.
    const emptyIdatDir = await createSamplePresetDir(join(root, 'empty-idat'))
    await writeFile(join(emptyIdatDir, 'avatar.png'), makeEmptyIdatPng(128))
    await expect(loadAndValidateBotPresetBundle(emptyIdatDir)).rejects.toMatchObject({
      code: 'bot_preset_invalid'
    })

    // Worker colliding with reserved home output file (preset-manifest.json) must fail before allocation.
    const collisionDir = await createSamplePresetDir(join(root, 'collision'))
    await writeFile(join(collisionDir, 'preset-manifest.json'), '# Hijack\n')
    await writeFile(
      join(collisionDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        presetId: 'acme.assistant',
        version: '1.0.0',
        displayName: 'Collision',
        soul: 'SOUL.md',
        workers: {
          hijack: { file: 'preset-manifest.json', skills: [] }
        }
      })
    )
    await expect(loadAndValidateBotPresetBundle(collisionDir)).rejects.toMatchObject({
      code: 'bot_preset_invalid'
    })

    // Safe directory name starting with `..` (e.g. `..notes/SOUL.md`) is contained and accepted.
    const dotDotPrefixDir = join(root, 'dotdot-prefix')
    await mkdir(join(dotDotPrefixDir, '..notes'), { recursive: true })
    await writeFile(join(dotDotPrefixDir, '..notes', 'SOUL.md'), '# Contained Soul\n')
    await writeFile(
      join(dotDotPrefixDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        presetId: 'acme.assistant',
        version: '1.0.0',
        displayName: 'DotDotPrefix',
        soul: '..notes/SOUL.md'
      })
    )
    const dotDotLoaded = await loadAndValidateBotPresetBundle(dotDotPrefixDir)
    expect(dotDotLoaded.soul.path).toBe('..notes/SOUL.md')
  })

  it('rejects symlink escapes when the host allows creating symlinks', async (ctx) => {
    const root = await makeTempDir('orca-preset-symlink-')
    const symlinkDir = await createSamplePresetDir(join(root, 'symlink-test'))
    const outsideFile = join(root, 'outside.md')
    await writeFile(outsideFile, '# Secret\n')
    await rm(join(symlinkDir, 'SOUL.md'))
    try {
      await symlink(outsideFile, join(symlinkDir, 'SOUL.md'))
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
        ctx.skip()
        return
      }
      throw error
    }
    await expect(loadAndValidateBotPresetBundle(symlinkDir)).rejects.toMatchObject({
      code: 'bot_preset_invalid'
    })
  })
})

describe('BotController.trustedApp.ensure', () => {
  it('creates idempotently by (appId, externalKey), preserves user edits, and injects SYSTEM.md + workers into preamble', async () => {
    const root = await makeTempDir('orca-ensure-bot-')
    const botsRoot = join(root, 'bots')
    const presetDir = await createSamplePresetDir(root)
    const preset = await loadAndValidateBotPresetBundle(presetDir)
    const { controller, getBots } = makeControllerFixture(botsRoot)

    // Concurrent ensure for same externalKey creates exactly one bot.
    const [first, second] = await Promise.all([
      controller.trustedApp.ensure({
        appId: 'acme.studio',
        externalKey: 'acme:proj-alpha',
        projectId: 'proj-alpha',
        projectName: 'Alpha Project',
        preset
      }),
      controller.trustedApp.ensure({
        appId: 'acme.studio',
        externalKey: 'acme:proj-alpha',
        projectId: 'proj-alpha',
        projectName: 'Alpha Project',
        preset
      })
    ])
    expect(getBots()).toHaveLength(1)
    expect(first.bot.id).toBe(second.bot.id)
    expect([first.created, second.created].sort()).toEqual([false, true])
    expect(isUploadAvatar(first.bot.avatar)).toBe(true)
    expect(first.bot.firstRun).toBeUndefined()

    const home = botHomeFolder(first.bot, botsRoot)
    expect(await readFile(join(home, 'SOUL.md'), 'utf8')).toContain(
      'You coordinate work for this project.'
    )
    expect(await readFile(join(home, BOT_HOME_SYSTEM_FILE), 'utf8')).toContain(
      'Stay strictly within the bound project scope.'
    )
    expect(await readFile(join(home, 'workers', 'planner.md'), 'utf8')).toContain('Planner')
    const savedAvatar = await readFile(join(home, BOT_AVATAR_FILE))
    expect(savedAvatar).toHaveLength(preset.avatar!.bytes.length)
    expect(savedAvatar.equals(preset.avatar!.bytes)).toBe(true)
    expect(await readFile(join(home, BOT_HOME_PRESET_RECEIPT_FILE), 'utf8')).toContain(
      preset.digest
    )

    // Preamble includes SYSTEM.md and worker template index for preset bots.
    const homeFiles = await readBotHomeFiles(localBotHomeFilesystem, home)
    const preamble = buildBotPreamble({
      name: first.bot.name,
      agent: first.bot.agent,
      ...homeFiles
    })
    expect(preamble).toContain('## SYSTEM.md')
    expect(preamble).toContain('Stay strictly within the bound project scope.')
    expect(preamble).toContain('## Worker templates')
    expect(preamble).toContain('workers/planner.md')

    // Simulate user customizing SOUL.md, MEMORY.md, SYSTEM.md, and bot name.
    await writeFile(join(home, 'SOUL.md'), '# User Custom Soul\n\nDo not overwrite me.\n')
    await writeFile(join(home, 'MEMORY.md'), '# Memory\n\n- 2026-12-29 User kept fact\n')
    await writeFile(join(home, BOT_HOME_SYSTEM_FILE), '# User Custom System\n')
    await controller.update(first.bot.id, { name: 'My Renamed Assistant' })

    // Re-ensuring the same externalKey MUST NOT overwrite any user data or create a new bot.
    const repeated = await controller.trustedApp.ensure({
      appId: 'acme.studio',
      externalKey: 'acme:proj-alpha',
      projectId: 'proj-alpha',
      preset
    })
    expect(repeated.created).toBe(false)
    expect(repeated.bot.id).toBe(first.bot.id)
    expect(repeated.bot.name).toBe('My Renamed Assistant')
    expect(repeated.loaded?.status).toBe('preserved')
    expect(repeated.loaded?.preservedUserData).toBe(true)
    expect(await readFile(join(home, 'SOUL.md'), 'utf8')).toContain('Do not overwrite me.')
    expect(await readFile(join(home, 'MEMORY.md'), 'utf8')).toContain('User kept fact')
    expect(await readFile(join(home, BOT_HOME_SYSTEM_FILE), 'utf8')).toContain('User Custom System')

    // Two distinct projects sharing the same preset displayName get distinct bots with unique names.
    const projB = await controller.trustedApp.ensure({
      appId: 'acme.studio',
      externalKey: 'acme:proj-beta',
      projectId: 'proj-beta',
      preset
    })
    const projC = await controller.trustedApp.ensure({
      appId: 'acme.studio',
      externalKey: 'acme:proj-gamma',
      projectId: 'proj-gamma',
      preset
    })
    expect(projB.created).toBe(true)
    expect(projC.created).toBe(true)
    expect(projB.bot.id).not.toBe(projC.bot.id)
    expect(projB.bot.name).toBe('Acme Project Bot')
    expect(projC.bot.name).toBe('Acme Project Bot 2')
    expect(getBots()).toHaveLength(3)

    // Resumed chat turn updates propagate edits to SYSTEM.md and preset worker templates.
    const initialTurnFiles = await readBotTurnHomeFiles(localBotHomeFilesystem, home)
    const launched = launchedBotTurnGiven({
      botId: first.bot.id,
      folder: home,
      files: {
        soul: initialTurnFiles.soul ?? null,
        memory: initialTurnFiles.memory ?? null,
        system: initialTurnFiles.system ?? null,
        workerTemplates: initialTurnFiles.workerTemplates ?? null
      },
      delivered: true,
      memoryRecord: 0,
      skillProjects: null,
      orcaRules: {
        block: 'rules',
        name: first.bot.name,
        delivered: true,
        recorded: null,
        rebuilt: false
      },
      prior: undefined,
      resumed: false
    })
    await writeFile(join(home, BOT_HOME_SYSTEM_FILE), '# Updated System Rules v2\n')
    const editedTurnFiles = await readBotTurnHomeFiles(localBotHomeFilesystem, home)
    const turnUpdate = botTurnHomeUpdate(launched, editedTurnFiles, new Map(), 0, true)
    expect(turnUpdate.updates.filter(Boolean).join('\n')).toContain('Updated System Rules v2')
    expect(turnUpdate.carried.system).toBe(true)
    expect(turnUpdate.contextKeys?.system).toBeTruthy()

    // Withdrawing a send carrying SYSTEM.md rolls back its receipt so the next attempt resends it.
    const afterCommit = {
      ...launched,
      ...turnUpdate.given(),
      carried: withBotTurnCarried(launched.carried, {
        id: 'send-1',
        ...carriedBotTurn(turnUpdate, null, null, null)
      })
    }
    const withdrawn = unrunBotTurn(afterCommit, 'send-1')
    expect(withdrawn).not.toBeNull()
    expect(withdrawn!.context.keys.system).toBe('?')
    const afterRollback = { ...afterCommit, ...withdrawn!.fields }
    const retriedUpdate = botTurnHomeUpdate(afterRollback, editedTurnFiles, new Map(), 0, true)
    expect(retriedUpdate.updates.filter(Boolean).join('\n')).toContain('Updated System Rules v2')

    // Host restart after SYSTEM.md & preset-manifest.json deletion must emit explicit empty replacements.
    const persistedKeys = {
      ...launched.launchedHomeKeys,
      ...turnUpdate.contextKeys
    }
    await rm(join(home, BOT_HOME_SYSTEM_FILE))
    await rm(join(home, BOT_HOME_PRESET_RECEIPT_FILE))
    const resumedAfterRestart = launchedBotTurnGiven({
      botId: first.bot.id,
      folder: home,
      files: { soul: initialTurnFiles.soul ?? null, memory: initialTurnFiles.memory ?? null },
      delivered: false,
      memoryRecord: 0,
      skillProjects: null,
      orcaRules: {
        block: 'rules',
        name: first.bot.name,
        delivered: false,
        recorded: 'rules-key',
        rebuilt: false
      },
      prior: undefined,
      resumed: true,
      recordedKeys: persistedKeys
    })
    const deletedTurnFiles = await readBotTurnHomeFiles(localBotHomeFilesystem, home)
    const removalUpdate = botTurnHomeUpdate(
      resumedAfterRestart,
      deletedTurnFiles,
      new Map(),
      0,
      true
    )
    const removalText = removalUpdate.updates.filter(Boolean).join('\n')
    expect(removalText).toContain('Your SYSTEM.md was updated')
    expect(removalText).toContain('(empty)')
    expect(removalText).toContain('Your preset worker templates were updated')
    expect(removalText).toContain('(none)')
  })

  it('normalizes derived names with control chars and completes persistence after a failed flush', async () => {
    const root = await makeTempDir('orca-ensure-persist-')
    const botsRoot = join(root, 'bots')
    let flushCalls = 0
    let notifyCalls = 0
    const { controller } = makeControllerFixture(botsRoot, {
      flushPendingOrThrowAsync: async () => {
        flushCalls += 1
        if (flushCalls === 1) {
          throw new Error('simulated disk flush failure')
        }
      },
      notifyBotsWritten: () => {
        notifyCalls += 1
      }
    })

    // First attempt saves in memory then fails flush.
    await expect(
      controller.trustedApp.ensure({
        appId: 'acme.studio',
        externalKey: 'acme:proj-newline',
        projectName: 'Alpha\nBeta\tControl'
      })
    ).rejects.toThrow('simulated disk flush failure')
    expect(notifyCalls).toBe(0)

    // Retry must complete the pending flush and notify before returning success.
    const retried = await controller.trustedApp.ensure({
      appId: 'acme.studio',
      externalKey: 'acme:proj-newline',
      projectName: 'Alpha\nBeta\tControl'
    })
    expect(flushCalls).toBe(2)
    expect(notifyCalls).toBe(1)
    expect(retried.bot.name).toBe('Alpha Beta Control')
    expect(BotSchema.safeParse(retried.bot).success).toBe(true)
  })

  it('persists receipt updates and rollback invalidations when only system or workerTemplates change', () => {
    const base = {
      ...agentSessionRecordFixture(),
      instructionsKey: 'rules-v1',
      botContextKeys: { soul: 'soul-v1', memory: 'mem-v1' }
    }
    const context = agentSessionInstructionsContext(base)
    const fence = base.lease.runtimeFence

    // Adding SYSTEM.md fingerprint alone must produce a new persisted record.
    const withSystem = recordAgentSessionInstructionsKey(base, {
      sessionId: base.sessionId,
      fence,
      context,
      botContextKeys: { system: 'sys-v1' }
    })
    expect(withSystem).not.toBe(base)
    expect(withSystem.botContextKeys).toEqual({
      soul: 'soul-v1',
      memory: 'mem-v1',
      system: 'sys-v1'
    })

    // Re-recording the exact same keys stays a no-op.
    expect(
      recordAgentSessionInstructionsKey(withSystem, {
        sessionId: base.sessionId,
        fence,
        context,
        botContextKeys: { system: 'sys-v1' }
      })
    ).toBe(withSystem)

    // Updating workerTemplates alone must also persist.
    const withWorkers = recordAgentSessionInstructionsKey(withSystem, {
      sessionId: base.sessionId,
      fence,
      context,
      botContextKeys: { workerTemplates: 'workers-v1' }
    })
    expect(withWorkers).not.toBe(withSystem)
    expect(withWorkers.botContextKeys).toEqual({
      soul: 'soul-v1',
      memory: 'mem-v1',
      system: 'sys-v1',
      workerTemplates: 'workers-v1'
    })

    // Rollback invalidations (`?`) touching only system or workerTemplates must persist via recordAgentSessionBotContextKeys.
    const rolledBackSystem = recordAgentSessionBotContextKeys(withWorkers, { system: '?' })
    expect(rolledBackSystem).not.toBe(withWorkers)
    expect(rolledBackSystem.botContextKeys?.system).toBe('?')

    const rolledBackWorkers = recordAgentSessionBotContextKeys(rolledBackSystem, {
      workerTemplates: '?'
    })
    expect(rolledBackWorkers).not.toBe(rolledBackSystem)
    expect(rolledBackWorkers.botContextKeys?.workerTemplates).toBe('?')
  })
})
