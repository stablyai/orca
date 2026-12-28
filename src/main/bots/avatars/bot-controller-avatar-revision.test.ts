import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { BOT_AVATAR_FILE, mascotAvatar } from '../../../shared/bot-avatar'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { BotController } from '../core/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../workspaces/bot-home'

/** A PNG header for a square image; `salt` changes the bytes without changing the size. */
function squarePng(size: number, salt = 0): Uint8Array {
  const bytes = new Uint8Array(32)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, size)
  new DataView(bytes.buffer).setUint32(20, size)
  bytes[31] = salt
  return bytes
}

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

describe('BotController', () => {
  let store: Store
  let bots: BotController
  const botsRoot = () => botsRootFolder()

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-profile-'))
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-home-'))
    store = createStore()
    const projectGroups = new RuntimeProjectGroupController({
      getStore: () => store,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(async () => undefined),
      acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn()
    })
    bots = new BotController({
      getStore: () => store,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: async (input) =>
        (await projectGroups.createFolderWorkspace(input)).folderWorkspace,
      deleteFolderWorkspace: vi.fn(async () => undefined),
      deleteBotAutomations: vi.fn(async () => undefined),
      leaveBotGroups: vi.fn(async () => {}),
      botsRoot: () => botsRootFolder(),
      slackIconsRoot: () => join(testState.dir, 'bot-slack-icons'),
      filesystem: localBotHomeFilesystem,
      forgetBot: vi.fn()
    })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  describe('avatar variants', () => {
    const storedVariants = async (id: string) => (await bots.readAvatarUpload(id, true)).variants

    it('keeps a still for legacy readers and versions the working picture independently', async () => {
      const { id } = await bots.create({ name: 'Reviewer' })
      const png = Buffer.from(squarePng(512))
      const needsYou = Buffer.from('47494638396180008000', 'hex').toString('base64')
      const first = await bots.setAvatarImage(id, png, 0, undefined, { needsYou })
      const variants = { needsYou, working: Buffer.from(squarePng(256, 1)).toString('base64') }
      const next = await bots.setAvatarImage(id, png, 1, undefined, variants)
      expect(next.avatar).not.toBe(first.avatar)
      // Teammates may read files within this folder. No original must be present.
      expect(
        readdirSync(join(botsRoot(), 'reviewer')).some((name) => name.includes('avatar-variants'))
      ).toBe(false)
      expect(
        readdirSync(botsRoot()).filter((name) => name.includes('avatar-variants'))
      ).toHaveLength(1)
      expect(await bots.readAvatarImage(id)).toEqual(png)
      expect(await storedVariants(id)).toEqual(variants)
      await expect(bots.setAvatarImage(id, png, 1)).rejects.toThrow('bot_avatar_changed')
      expect(await storedVariants(id)).toEqual(variants)
      // A still-only client can replace the PNG without writing the companion.
      const still = join(botsRoot(), 'reviewer', BOT_AVATAR_FILE)
      writeFileSync(still, squarePng(512, 2))
      expect(await storedVariants(id)).toBeUndefined()
      writeFileSync(still, png)
      await bots.setAvatarImage(id, png, 2)
      expect(
        readdirSync(botsRoot()).filter((name) => name.includes('avatar-variants'))
      ).toHaveLength(0)
      expect(await storedVariants(id)).toBeUndefined()
      expect(await bots.readAvatarImage(id)).toEqual(png)
    })

    it('removes a companion left by a failed removal on the next picture write', async () => {
      const { id } = await bots.create({ name: 'Reviewer' })
      const needsYou = Buffer.from('47494638396180008000', 'hex').toString('base64')
      await bots.setAvatarImage(id, Buffer.from(squarePng(512)), 0, undefined, { needsYou })
      const companions = () =>
        readdirSync(botsRoot()).filter((name) => name.includes('avatar-variants'))
      expect(companions()).toHaveLength(1)
      const remove = vi
        .spyOn(localBotHomeFilesystem, 'removeFile')
        .mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
      await bots.update(id, { avatar: mascotAvatar('A1') })
      remove.mockRestore()
      expect(companions()).toHaveLength(1)
      await bots.update(id, { avatar: mascotAvatar('A1') })
      expect(companions()).toHaveLength(0)
    })

    it('keeps the previous working picture when saving bot.json fails', async () => {
      const { id } = await bots.create({ name: 'Reviewer' })
      const png = Buffer.from(squarePng(512))
      const needsYou = Buffer.from('47494638396180008000', 'hex').toString('base64')
      const before = { needsYou, working: Buffer.from(squarePng(256, 1)).toString('base64') }
      await bots.setAvatarImage(id, png, 0, undefined, before)
      const writeText = localBotHomeFilesystem.writeText
      const failManifest = vi
        .spyOn(localBotHomeFilesystem, 'writeText')
        .mockImplementation((path, text, options) =>
          path.endsWith('bot.json')
            ? Promise.reject(new Error('disk full'))
            : writeText(path, text, options)
        )
      const after = { needsYou, working: Buffer.from(squarePng(256, 2)).toString('base64') }
      await expect(bots.setAvatarImage(id, png, 1, undefined, after)).rejects.toThrow('disk full')
      failManifest.mockRestore()
      expect(await storedVariants(id)).toEqual(before)
    })

    it('rejects non-raster, tiny and oversized companions before changing a picture', async () => {
      const { id } = await bots.create({ name: 'Reviewer' })
      const png = Buffer.from(squarePng(512))
      await bots.setAvatarImage(id, png)
      const tooLarge = Buffer.alloc(2 * 1024 * 1024)
      tooLarge.set(squarePng(128))
      for (const data of [Buffer.from('<svg/>'), Buffer.from(squarePng(127)), tooLarge]) {
        await expect(
          bots.setAvatarImage(id, squarePng(512, 1), 1, undefined, {
            working: data.toString('base64')
          })
        ).rejects.toThrow('bot_avatar_invalid')
      }
      expect(await bots.readAvatarImage(id)).toEqual(png)
      expect(await storedVariants(id)).toBeUndefined()
    })
  })

  describe('avatar revision', () => {
    it('lets exactly one of two uploads expecting the same revision commit', async () => {
      const bot = await bots.create({ name: 'Reviewer' })
      const custom = await bots.setAvatarImage(bot.id, squarePng(512))
      const results = await Promise.allSettled([
        bots.setAvatarImage(bot.id, squarePng(512, 1), custom.avatarRevision),
        bots.setAvatarImage(bot.id, squarePng(512, 2), custom.avatarRevision)
      ])

      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected'])
      expect(readFileSync(join(botsRoot(), 'reviewer', BOT_AVATAR_FILE))).toEqual(
        Buffer.from(squarePng(512, 1))
      )
    })

    it('refuses every picture edit once the home is gone, writing neither the folder nor the record', async () => {
      const { id } = await bots.create({ name: 'Reviewer', avatar: mascotAvatar('A1') })
      const folder = join(botsRoot(), 'reviewer')
      rmSync(folder, { recursive: true })
      const saved = structuredClone(bots.list())
      const missing = `This bot's folder was moved or deleted. Restore it to ${folder} to make changes.`

      await expect(
        bots.update(id, { name: 'Renamed', avatar: mascotAvatar('B1') })
      ).rejects.toThrow(missing)
      await expect(bots.update(id, { avatarColor: 'blue' })).rejects.toThrow(missing)
      await expect(bots.update(id, { avatarOutfit: null })).rejects.toThrow(missing)
      await expect(bots.setAvatarImage(id, squarePng(512))).rejects.toThrow(missing)
      await expect(bots.setAvatarImage(id, squarePng(512), 0)).rejects.toThrow(missing)
      await expect(bots.generationRevision(id, 0)).rejects.toThrow(missing)
      expect(existsSync(folder)).toBe(false)
      expect(bots.list()).toEqual(saved)

      expect((await bots.update(id, { name: 'Renamed' })).name).toBe('Renamed')
      expect(existsSync(folder)).toBe(false)
      await bots.delete({ botId: id, deleteFolder: true })
      expect(bots.list()).toEqual([])
    })

    it("keeps the revision in the home's bot.json, so a profile that lost its last save still refuses, renamed or not", async () => {
      const bot = await bots.create({ name: 'Reviewer' })
      const saved = await bots.setAvatarImage(bot.id, squarePng(512))
      expect(
        JSON.parse(readFileSync(join(botsRoot(), 'reviewer', 'bot.json'), 'utf8')).avatarRevision
      ).toBe(1)
      // The profile's debounced write never happened: the record is back where it was.
      store.saveBot({ ...saved, avatarRevision: undefined })
      // A rename rewrites bot.json from that record, and keeps the revision.
      await bots.update(bot.id, { name: 'Reviewer Two' })

      await expect(bots.setAvatarImage(bot.id, squarePng(512, 1), 0)).rejects.toThrow(
        'bot_avatar_changed'
      )
      expect((await bots.setAvatarImage(bot.id, squarePng(512, 1), 1)).avatarRevision).toBe(2)
    })

    it('serializes readAvatarUpload against concurrent setAvatarImage so bytes and label never tear', async () => {
      const bot = await bots.create({ name: 'Reviewer' })
      await bots.setAvatarImage(bot.id, squarePng(512, 1))
      const secondPng = squarePng(512, 2)
      const originalReplaceBytes = localBotHomeFilesystem.replaceBytes.bind(localBotHomeFilesystem)
      let concurrentRead: Promise<{ png: Buffer | null; avatar: string | null }> | null = null
      let releaseWrite: (() => void) | null = null
      const writeGate = new Promise<void>((resolve) => {
        releaseWrite = resolve
      })

      vi.spyOn(localBotHomeFilesystem, 'replaceBytes').mockImplementationOnce(
        async (path, bytes) => {
          await originalReplaceBytes(path, bytes)
          // avatar.png now holds secondPng while the store still holds the first avatar label.
          concurrentRead = bots.readAvatarUpload(bot.id)
          await writeGate
        }
      )

      try {
        const writePromise = bots.setAvatarImage(bot.id, secondPng)
        while (!concurrentRead) {
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
        releaseWrite!()
        const [saved, observed] = await Promise.all([writePromise, concurrentRead])
        expect(observed).toEqual({
          png: Buffer.from(secondPng),
          avatar: saved.avatar
        })
      } finally {
        vi.restoreAllMocks()
      }
    })
  })
})
