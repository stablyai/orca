import { EventEmitter } from 'node:events'
import { existsSync, linkSync, readFileSync, readdirSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_BOT_AVATAR_SOURCE_BYTES } from '../../shared/bot-avatar'
import * as images from './avatar-image-file-read'
import * as gate from '../../shared/shell/launch/agents/agy-shell-function'
import { antigravityConversationIds } from './avatar-image-agent-output'
import { credential } from '../antigravity/native-account-test-fixtures'
import { profileDirectoryIdentity } from '../antigravity/profiles/antigravity-profile-paths'
import * as discovery from '../antigravity/agy-discovery-home'
import { runAvatarImageAgent } from './avatar-image-agent-run'

let profileDir: string | undefined
let profileIdentity: string[] | undefined
const readLogin = vi.fn()
vi.mock('../antigravity/native-credential-backend', () => ({
  createAntigravityHostCredentialBackend: () => ({ read: readLogin })
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => tempDirs[0]
}))
vi.mock('../antigravity/profiles/agy-isolation-capability', () => ({
  probeAgyIsolationCapability: async () => ({ status: 'supported', binaryPath: '/bin/agy' })
}))
vi.mock('../antigravity/profiles/agy-headless-launch', () => ({
  managedAgyHeadlessLaunch: async () =>
    profileDir ? { program: '/bin/agy', profileDir, profileIdentity } : null
}))

type FakeRunAction = (ctx: {
  cwd: string
  env: NodeJS.ProcessEnv | undefined
}) => Promise<{ stdout: string; stderr?: string; code?: number }>

let nextRunAction: FakeRunAction | null = null
let abortDuringLookup: AbortController | null = null

vi.mock('../text-generation/execution/source-control-agent-launch', () => ({
  findSourceControlAgentBinary: async (input: { binary: string; signal?: AbortSignal }) => {
    abortDuringLookup?.abort()
    input.signal?.throwIfAborted()
    return `/bin/${input.binary}`
  },
  spawnSourceControlAgent: (input: { cwd: string; env?: NodeJS.ProcessEnv }) => {
    const stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} })
    const stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} })
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      stdin: null,
      pid: 999_999,
      kill: () => true
    })

    const action = nextRunAction
    nextRunAction = null
    queueMicrotask(async () => {
      try {
        const result = action
          ? await action({ cwd: input.cwd, env: input.env })
          : { stdout: '', code: 0 }
        if (result.stdout) {
          stdout.emit('data', result.stdout)
        }
        if (result.stderr) {
          stderr.emit('data', result.stderr)
        }
        child.emit('close', result.code ?? 0)
      } catch (error) {
        child.emit('error', error)
      }
    })
    return child
  }
}))

vi.mock('../text-generation/execution/source-control-agent-termination', () => ({
  killSourceControlAgentProcess: vi.fn(async () => {})
}))

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const DIR_LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'

const tempDirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  profileDir = undefined
  nextRunAction = null
  abortDuringLookup = null
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function envForHome(home: string): NodeJS.ProcessEnv {
  return { HOME: home, USERPROFILE: home }
}

function agyResultLine(conversationId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: 'result',
    conversation_id: conversationId,
    result: { status: 'SUCCESS', response: 'Generated avatar', ...extra }
  })
}

async function seedConversation(
  agyHome: string,
  id: string,
  options: { withBrain?: boolean; withImage?: Buffer; withDb?: boolean } = {}
): Promise<{ brainDir: string; dbPath: string; walPath: string; shmPath: string }> {
  const brainDir = join(agyHome, 'brain', id)
  const conversationsDir = join(agyHome, 'conversations')
  const dbPath = join(conversationsDir, `${id}.db`)
  const walPath = join(conversationsDir, `${id}.db-wal`)
  const shmPath = join(conversationsDir, `${id}.db-shm`)
  if (options.withBrain !== false) {
    await mkdir(brainDir, { recursive: true })
    if (options.withImage) {
      await writeFile(join(brainDir, 'avatar.png'), options.withImage)
    }
  }
  if (options.withDb !== false) {
    await mkdir(conversationsDir, { recursive: true })
    await writeFile(dbPath, 'sqlite-data')
    await writeFile(walPath, 'wal-data')
    await writeFile(shmPath, 'shm-data')
  }
  return { brainDir, dbPath, walPath, shmPath }
}

async function tryFileSymlink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath)
    return true
  } catch (error) {
    if (
      process.platform === 'win32' &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EPERM'
    ) {
      return false
    }
    throw error
  }
}

describe('antigravityConversationIds', () => {
  it('extracts only valid UUID conversation_ids from documented stream-json event envelopes, main first', () => {
    const mainId = '11111111-1111-4111-8111-111111111111'
    const subId = '22222222-2222-4222-8222-222222222222'
    const foreignPayloadId = '44444444-4444-4444-8444-444444444444'
    const stdout = [
      // Non-event JSON line must be ignored.
      JSON.stringify({ conversation_id: '33333333-3333-4333-8333-333333333333' }),
      // Invalid / traversal / reserved-name IDs must be rejected.
      JSON.stringify({ event: 'step_update', conversation_id: '../outside' }),
      JSON.stringify({ event: 'step_update', conversation_id: 'a/b' }),
      JSON.stringify({ event: 'step_update', conversation_id: 'a\\b' }),
      JSON.stringify({ event: 'step_update', conversation_id: 'CON' }),
      JSON.stringify({ event: 'step_update', conversation_id: 'not-a-uuid' }),
      JSON.stringify({ event: 'step_update', conversation_id: `${mainId}\0` }),
      // Documented step_update.subagent_info.subagents[].conversation_id is read; tool_info and arbitrary payloads are ignored.
      JSON.stringify({
        event: 'step_update',
        payload: { conversation_id: foreignPayloadId },
        step_update: {
          tool_info: { output: { conversation_id: foreignPayloadId } },
          subagent_info: {
            subagents: [{ conversation_id: subId }, { conversation_id: '../escape' }]
          }
        },
        conversation_id: mainId
      }),
      // Case-variant duplicate must not be emitted twice.
      JSON.stringify({ event: 'result', conversation_id: mainId.toUpperCase() })
    ].join('\n')

    expect(antigravityConversationIds(stdout)).toEqual([mainId, subId])
  })
})

describe('runAvatarImageAgent cancel', () => {
  it('stops the agent lookup on abort and spawns nothing', async () => {
    nextRunAction = async () => ({ stdout: '' })
    abortDuringLookup = new AbortController()
    const outcome = await runAvatarImageAgent({
      agent: 'codex',
      prompt: 'a fox',
      env: envForHome(await makeTempDir('orca-avatar-cancel-')),
      signal: abortDuringLookup.signal
    })
    expect(outcome).toEqual({ ok: false, error: 'canceled' })
    expect(nextRunAction).not.toBeNull()
  })
})

describe('runAvatarImageAgent Antigravity containment and ownership', () => {
  it('never reads or deletes a pre-existing conversation_id returned by agy (including case variants and db-only sessions)', async () => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const userHome = await makeTempDir('orca-avatar-existing-')
    const agyHome = join(userHome, '.gemini', 'antigravity-cli')
    const existingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const dbOnlyId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

    const existing = await seedConversation(agyHome, existingId, { withImage: PNG_BYTES })
    const dbOnly = await seedConversation(agyHome, dbOnlyId, { withBrain: false, withDb: true })

    nextRunAction = async () => {
      // Even if a pre-existing db-only conversation gains a brain image during the run, it is not owned.
      await mkdir(dbOnly.brainDir, { recursive: true })
      await writeFile(join(dbOnly.brainDir, 'sneaky.png'), PNG_BYTES)
      return {
        stdout: [agyResultLine(existingId.toUpperCase()), agyResultLine(dbOnlyId)].join('\n')
      }
    }

    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a robot',
      env: envForHome(userHome),
      signal: new AbortController().signal
    })

    expect(outcome).toEqual({ ok: false, error: 'no-image' })
    expect(existsSync(join(existing.brainDir, 'avatar.png'))).toBe(true)
    expect(existsSync(existing.dbPath)).toBe(true)
    expect(existsSync(existing.walPath)).toBe(true)
    expect(existsSync(existing.shmPath)).toBe(true)
    expect(existsSync(dbOnly.dbPath)).toBe(true)
    expect(existsSync(join(dbOnly.brainDir, 'sneaky.png'))).toBe(true)
  })

  it('rejects a symlinked brain/<conversation_id> escaping antigravity-cli and neither reads nor deletes the target', async () => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const userHome = await makeTempDir('orca-avatar-symlink-dir-')
    const outside = await makeTempDir('orca-avatar-outside-')
    const agyHome = join(userHome, '.gemini', 'antigravity-cli')
    const linkedId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

    await writeFile(join(outside, 'secret.png'), PNG_BYTES)
    await writeFile(join(outside, 'keep.txt'), 'do-not-delete')
    await mkdir(join(agyHome, 'brain'), { recursive: true })

    nextRunAction = async () => {
      await symlink(outside, join(agyHome, 'brain', linkedId), DIR_LINK_TYPE)
      return { stdout: agyResultLine(linkedId) }
    }

    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a cat',
      env: envForHome(userHome),
      signal: new AbortController().signal
    })

    expect(outcome).toEqual({ ok: false, error: 'no-image' })
    expect(existsSync(join(outside, 'secret.png'))).toBe(true)
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true)
    const linkStats = await lstat(join(agyHome, 'brain', linkedId))
    expect(linkStats.isSymbolicLink()).toBe(true)
  })

  it('cleans up an owned brain/<id> containing a nested directory symlink without deleting the outside target', async () => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const userHome = await makeTempDir('orca-avatar-nested-link-')
    const outside = await makeTempDir('orca-avatar-outside-dir-')
    const agyHome = join(userHome, '.gemini', 'antigravity-cli')
    const newId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

    const outsideDir = join(outside, 'victim-dir')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'keep.txt'), 'keep-nested')

    nextRunAction = async () => {
      const brainDir = join(agyHome, 'brain', newId)
      await mkdir(join(brainDir, 'nested-real'), { recursive: true })
      await writeFile(join(brainDir, 'nested-real', 'artifact.txt'), 'owned')
      await symlink(outsideDir, join(brainDir, 'nested-link'), DIR_LINK_TYPE)
      return { stdout: agyResultLine(newId) }
    }

    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a dog',
      env: envForHome(userHome),
      signal: new AbortController().signal
    })

    expect(outcome).toEqual({ ok: false, error: 'no-image' })
    expect(existsSync(join(outsideDir, 'keep.txt'))).toBe(true)
    expect(existsSync(join(agyHome, 'brain', newId))).toBe(false)
  })

  it('rejects symlinked image files and symlinked db files escaping antigravity-cli without deleting outside targets', async (ctx) => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const userHome = await makeTempDir('orca-avatar-symlink-file-')
    const outside = await makeTempDir('orca-avatar-outside-file-')
    const agyHome = join(userHome, '.gemini', 'antigravity-cli')
    const newId = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'

    const outsidePng = join(outside, 'secret.png')
    const outsideDb = join(outside, 'victim.db')
    await writeFile(outsidePng, PNG_BYTES)
    await writeFile(outsideDb, 'keep-db')

    // Probe file-symlink permission before running so Windows without Developer Mode skips explicitly.
    const probeLink = join(outside, 'probe-link.png')
    if (!(await tryFileSymlink(outsidePng, probeLink))) {
      ctx.skip()
      return
    }
    await rm(probeLink, { force: true })

    nextRunAction = async () => {
      const brainDir = join(agyHome, 'brain', newId)
      await mkdir(brainDir, { recursive: true })
      await mkdir(join(agyHome, 'conversations'), { recursive: true })
      await symlink(outsidePng, join(brainDir, 'escape.png'))
      await symlink(outsideDb, join(agyHome, 'conversations', `${newId}.db`))
      return { stdout: agyResultLine(newId) }
    }

    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a dog',
      env: envForHome(userHome),
      signal: new AbortController().signal
    })

    expect(outcome).toEqual({ ok: false, error: 'no-image' })
    expect(existsSync(outsidePng)).toBe(true)
    expect(existsSync(outsideDb)).toBe(true)
    // Symlinked db entry itself was refused (not unlinked), while the owned real brain dir was cleaned safely.
    const dbLinkStats = await lstat(join(agyHome, 'conversations', `${newId}.db`))
    expect(dbLinkStats.isSymbolicLink()).toBe(true)
    expect(existsSync(join(agyHome, 'brain', newId))).toBe(false)
  })

  it('rejects a symlinked brain root and a mid-run swap of ~/.gemini', async () => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    // 1. Pre-existing symlinked brain root pointing outside
    const userHome1 = await makeTempDir('orca-avatar-linked-brain-')
    const outside1 = await makeTempDir('orca-avatar-outside-brain-')
    const agyHome1 = join(userHome1, '.gemini', 'antigravity-cli')
    const id1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    await mkdir(agyHome1, { recursive: true })
    await symlink(outside1, join(agyHome1, 'brain'), DIR_LINK_TYPE)

    let spawnedForLinkedBrain = false
    nextRunAction = async () => {
      spawnedForLinkedBrain = true
      await mkdir(join(outside1, id1), { recursive: true })
      await writeFile(join(outside1, id1, 'victim.png'), PNG_BYTES)
      return { stdout: agyResultLine(id1) }
    }

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const outcome1 = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a tree',
      env: envForHome(userHome1),
      signal: new AbortController().signal
    })
    warn.mockRestore()

    expect(outcome1).toEqual({ ok: false, error: 'failed' })
    expect(spawnedForLinkedBrain).toBe(false)
    expect(existsSync(join(outside1, id1))).toBe(false)

    // 2. Mid-run swap of ~/.gemini to another directory containing a pre-existing victim conversation
    const userHome2 = await makeTempDir('orca-avatar-swap-gemini-')
    const victimGemini = await makeTempDir('orca-avatar-victim-gemini-')
    const backupGemini = join(userHome2, '.gemini-original')
    const id2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    await mkdir(join(userHome2, '.gemini', 'antigravity-cli', 'brain'), { recursive: true })
    await seedConversation(join(victimGemini, 'antigravity-cli'), id2, { withImage: PNG_BYTES })

    nextRunAction = async () => {
      await rename(join(userHome2, '.gemini'), backupGemini)
      await symlink(victimGemini, join(userHome2, '.gemini'), DIR_LINK_TYPE)
      return { stdout: agyResultLine(id2) }
    }

    const outcome2 = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a star',
      env: envForHome(userHome2),
      signal: new AbortController().signal
    })

    expect(outcome2).toEqual({ ok: false, error: 'no-image' })
    expect(existsSync(join(victimGemini, 'antigravity-cli', 'brain', id2, 'avatar.png'))).toBe(true)
    expect(existsSync(join(victimGemini, 'antigravity-cli', 'conversations', `${id2}.db`))).toBe(
      true
    )
  })

  it('reads and cleans up a legitimate newly-created conversation while preserving pre-existing conversations (including under a symlinked ~/.gemini)', async () => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const userHome = await makeTempDir('orca-avatar-legit-')
    const realGemini = await makeTempDir('orca-avatar-real-gemini-')
    await symlink(realGemini, join(userHome, '.gemini'), DIR_LINK_TYPE)
    const agyHome = join(realGemini, 'antigravity-cli')

    const existingId = '10101010-1010-4010-8010-101010101010'
    const mainId = '20202020-2020-4020-8020-202020202020'
    const subId = '30303030-3030-4030-8030-303030303030'

    const existing = await seedConversation(agyHome, existingId, { withImage: PNG_BYTES })
    // Seed 35 pre-existing IDs so they cannot crowd out newly owned IDs under the 32-ID cap.
    const extraPreExistingIds = Array.from(
      { length: 35 },
      (_, i) => `50505050-5050-4050-8050-${String(i).padStart(12, '0')}`
    )
    await Promise.all(
      extraPreExistingIds.map((id) =>
        seedConversation(agyHome, id, { withBrain: false, withDb: true })
      )
    )
    // A symlinked annotations folder must not break avatar generation since annotations is never touched.
    const externalAnnotations = await makeTempDir('orca-avatar-annotations-')
    await symlink(externalAnnotations, join(agyHome, 'annotations'), DIR_LINK_TYPE)

    nextRunAction = async () => {
      // Main conversation has an oversized PNG; reader must fall back to the subagent's valid PNG.
      await seedConversation(agyHome, mainId, {
        withBrain: true,
        withImage: Buffer.alloc(MAX_BOT_AVATAR_SOURCE_BYTES + 1, 1),
        withDb: true
      })
      await seedConversation(agyHome, subId, { withImage: PNG_BYTES, withDb: true })
      return {
        stdout: [
          ...extraPreExistingIds.map((id) =>
            JSON.stringify({ event: 'init', conversation_id: id })
          ),
          // Also mentions pre-existing ID; it must stay untouched.
          JSON.stringify({ event: 'init', conversation_id: existingId }),
          JSON.stringify({
            event: 'step_update',
            conversation_id: mainId,
            step_update: { subagent_info: { subagents: [{ conversation_id: subId }] } }
          }),
          agyResultLine(mainId)
        ].join('\n')
      }
    }

    const outcome = await runAvatarImageAgent({
      agent: 'antigravity',
      prompt: 'Draw a lighthouse',
      env: envForHome(userHome),
      signal: new AbortController().signal
    })

    expect(outcome).toEqual({
      ok: true,
      image: { mimeType: 'image/png', base64: PNG_BYTES.toString('base64') }
    })
    // Pre-existing conversation is completely untouched.
    expect(existsSync(join(existing.brainDir, 'avatar.png'))).toBe(true)
    expect(existsSync(existing.dbPath)).toBe(true)
    // Newly created main + subagent conversations are cleaned up.
    expect(existsSync(join(agyHome, 'brain', mainId))).toBe(false)
    expect(existsSync(join(agyHome, 'conversations', `${mainId}.db`))).toBe(false)
    expect(existsSync(join(agyHome, 'conversations', `${mainId}.db-wal`))).toBe(false)
    expect(existsSync(join(agyHome, 'conversations', `${mainId}.db-shm`))).toBe(false)
    expect(existsSync(join(agyHome, 'brain', subId))).toBe(false)
    expect(existsSync(join(agyHome, 'conversations', `${subId}.db`))).toBe(false)
  })

  const id = '60606060-6060-4060-8060-606060606060'
  async function isolated(managed = false) {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
    const home = await makeTempDir('orca-avatar-')
    profileDir = managed ? join(home, 'antigravity-profiles', 'a') : undefined
    const app = join(profileDir ?? join(home, '.gemini'), 'antigravity-cli')
    await mkdir(app, { recursive: true, mode: 0o700 })
    if (profileDir) {
      profileIdentity = await Promise.all([profileDir, app].map(profileDirectoryIdentity))
    }
    readLogin.mockResolvedValue({ contents: credential('a'), unified: false })
    await writeFile(join(app, 'installation_id'), id, { mode: 0o600 })
    const token = join(app, 'antigravity-oauth-token')
    await writeFile(token, credential(managed ? 'a' : 'b'), { mode: 0o600 })
    const old = await seedConversation(app, id)
    const controller = new AbortController()
    const env = envForHome(home)
    const run = () =>
      runAvatarImageAgent({ agent: 'antigravity', prompt: 'bird', env, signal: controller.signal })
    return { home, old, controller, run, app, token }
  }

  const generate: FakeRunAction = async ({ env }) => {
    const app = join(env!.GEMINI_HOME!, 'antigravity-cli')
    expect(readFileSync(join(app, 'antigravity-oauth-token'), 'utf8')).toBe(credential('a'))
    await seedConversation(app, id, { withImage: PNG_BYTES })
    return { stdout: agyResultLine(id) }
  }
  it.each([false, true])('isolates the active login (managed %s)', async (managed) => {
    const { old, run, home } = await isolated(managed)
    nextRunAction = generate
    expect((await run()).ok).toBe(true)
    expect(readdirSync(join(home, 'agy-discovery'))).toEqual([])
    expect(readFileSync(old.dbPath, 'utf8')).toBe('sqlite-data')
  })
  it('accepts a keyring-only login and refuses a missing login', async () => {
    const { token, run } = await isolated()
    await rm(token)
    nextRunAction = generate
    expect((await run()).ok).toBe(true)
    await writeFile(token, credential('b'))
    readLogin.mockResolvedValue(null)
    expect(await run()).toEqual({ ok: false, error: 'failed' })
  })
  it('rejects oversized custom settings before staging settings or a login', async () => {
    const { run, app } = await isolated()
    const path = await makeTempDir('avatar-stage-')
    vi.spyOn(discovery, 'agyDiscoveryFolder').mockResolvedValue({ path, remove: async () => {} })
    await writeFile(join(app, 'settings.json'), '{"modelProvider":"custom"}'.padEnd(1048577))
    expect(await run()).toEqual({ ok: false, error: 'failed' })
    expect(readdirSync(join(path, '.gemini', 'antigravity-cli'))).toEqual([])
  })
  it('rejects a hard link arriving as the owned images are listed', async () => {
    const { run, app } = await isolated()
    const external = join(app, 'external.png')
    await writeFile(external, PNG_BYTES)
    nextRunAction = async ({ env }) => {
      await seedConversation(join(env!.GEMINI_HOME!, 'antigravity-cli'), id)
      return { stdout: agyResultLine(id) }
    }
    const { containedAvatarImagesIn: list } = images
    vi.spyOn(images, 'containedAvatarImagesIn').mockImplementationOnce((dir, start) => {
      linkSync(external, join(dir, 'avatar.png'))
      return list(dir, start)
    })
    expect(await run()).toEqual({ ok: false, error: 'no-image' })
  })
  it('cleans up after failure and cancellation', async () => {
    const { run, controller, home } = await isolated()
    nextRunAction = async () => ({ stdout: '', code: 1 })
    expect(await run()).toEqual({ ok: false, error: 'failed' })
    nextRunAction = async () => {
      controller.abort()
      return { stdout: '' }
    }
    expect(await run()).toEqual({ ok: false, error: 'canceled' })
    expect(readdirSync(join(home, 'agy-discovery'))).toEqual([])
  })
  it('refuses missing installation IDs, linked settings and replacement profiles', async () => {
    const { run, home, app, token } = await isolated(true)
    const installation = join(app, 'installation_id')
    const failed = { ok: false, error: 'failed' }
    await rm(installation)
    expect(await run()).toEqual(failed)
    expect(existsSync(installation)).toBe(false)
    await writeFile(installation, id)
    if (await tryFileSymlink(token, join(app, 'settings.json'))) {
      expect(await run()).toEqual(failed)
    }
    await rm(join(app, 'settings.json'), { force: true })
    const { agyDiscoveryFolder } = discovery
    vi.spyOn(discovery, 'agyDiscoveryFolder').mockImplementation(async (data) => {
      await rename(profileDir!, join(home, 'old'))
      await mkdir(app, { recursive: true, mode: 0o700 })
      await writeFile(installation, id)
      await writeFile(token, credential('b'))
      return agyDiscoveryFolder(data)
    })
    expect(await run()).toEqual(failed)
    expect(readFileSync(token, 'utf8')).toBe(credential('b'))
  })
})
