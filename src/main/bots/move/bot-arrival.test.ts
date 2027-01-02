import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { BotArrivalState } from '#shared/bots/move/bot-move'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { BotController, type BotControllerDependencies } from '../core/bot-controller'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { workHere } from './bot-moved-work'

const BOT_ID = 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11'
const move = {
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId: BOT_ID,
  installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
}
const otherMove = { ...move, moveId: '0d5f1c52-0f6c-4b53-9d55-0a7be8a4cf02' }
type ArrivedChat = NonNullable<BotArrivalState['chats']>[number]
const chatOf = (sessionId: string, file = sessionId, copy = 1): ArrivedChat => ({
  sessionId,
  copy,
  botMove: move.moveId,
  installationId: move.installationId,
  targetInstallationId: move.targetInstallationId,
  targetSessionId: `${sessionId}-there`,
  file: { id: file, byteLength: 1, sha256: '' },
  label: 'MacBook',
  worktree: 'id:none',
  agent: 'codex'
})
// Windows makes links only for some users.
const canLink = process.platform !== 'win32'
const input = { name: 'Scout', agent: 'codex' } as const

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-arrival-'))
  installFakeAppEnvironment({ getPath: () => root })
})
afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

const homes = () => (existsSync(join(root, 'bots')) ? readdirSync(join(root, 'bots')) : [])
const waiting = () => readdirSync(join(root, 'arriving-bots'))
const textOfFile = (path: string) => readFileSync(path, 'utf8')
const textOf = (...path: string[]) => readFileSync(join(root, ...path), 'utf8')

type Step = 'take' | undefined
/** What the cloud says to each step; null when its answer is lost. */
type Says = (step: Step) => { state: string; here: boolean } | { error: string } | null

/** This computer, started on what the last run left on disk. */
function start(says: Says = () => null) {
  const asked: Step[] = []
  const call = async (_path: string, body: { step?: 'take' } | undefined) => {
    asked.push(body?.step)
    const answer = says(body?.step)
    const no = { ok: false, retryAfterMs: null } as const
    return !answer
      ? { ...no, status: null, error: null }
      : 'error' in answer
        ? { ...no, status: 409, error: answer.error }
        : { ok: true, value: answer }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step uses only these, and its answers are of its schema.
  const cloud = <ReturnType<NonNullable<BotControllerDependencies['connectorCloud']>>>{
    call,
    withConnection: (run: () => Promise<unknown>) => run(),
    signedInAccount: () => 'ada'
  }
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const deps = {
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (home: Parameters<Store['createFolderWorkspace']>[0]) =>
      store.createFolderWorkspace(home),
    deleteFolderWorkspace: async (id: string) => store.removeFolderWorkspace(id),
    deleteBotAutomations: async () => {},
    installArrivedChat: async (_chat: ArrivedChat, _file: string, _worktree: string) => {},
    botsRoot: () => join(root, 'bots'),
    slackIconsRoot: () => join(root, 'icons'),
    shareRolesFile: () => join(root, 'roles.json'),
    filesystem: { ...localBotHomeFilesystem },
    connectorCloud: () => cloud
  }
  const bots = new BotController(deps)
  return {
    asked,
    store,
    deps,
    bots,
    arrivals: bots.arrivals,
    stop: () => store.freezeWritesAsync(),
    live: () => bots.list().map(({ id, name }) => [id, name])
  }
}
const arrive = async (to: ReturnType<typeof start>) => {
  expect(await to.arrivals.arrive(move, input)).toBe('absent')
  return sendHome(to, 1)
}
const sendHome = (to: ReturnType<typeof start>, copy: number, soul = 'I am Scout') =>
  to.arrivals.keepHome(move, copy, async (folder) => {
    mkdirSync(folder)
    writeFileSync(join(folder, 'SOUL.md'), soul)
    return folder
  })

/** The first write that holds `state` fails, once `meanwhile` has run. */
function failSaveOf(store: Store, state: string, meanwhile = () => {}) {
  const flush = store.flushPendingOrThrowAsync
  let failed = false
  vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
    if (!failed && store.parts.bots.getBotOfferRow('botArrival', move.moveId)?.state === state) {
      failed = true
      meanwhile()
      await new Promise((resolve) => setImmediate(resolve))
      throw new Error('disk full')
    }
    return flush(...args)
  })
}

const take = async (to: string) => {
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, `rows of ${basename(to)}`)
}

// Two computers acting as one bot, or none: what this one decided must outlive a stop and a late ask.
describe('a bot that moves here', () => {
  it('is no bot and no workspace until it goes live under its own id, and a late cancel cannot undo it', async () => {
    const first = start()
    await arrive(first)
    expect([first.store.getBotsIncludingPending(), homes()]).toEqual([[], []])
    expect(first.store.getFolderWorkspaces()).toEqual([])
    expect(await first.arrivals.decision(move)).toBe('absent')
    await first.stop()

    const second = start()
    await second.arrivals.resume()
    expect(await second.arrivals.arrive(move, input)).toBe('absent')
    expect(await second.arrivals.open(move)).toBe('arrived')
    expect([second.live(), homes(), waiting()]).toEqual([[[BOT_ID, 'Scout']], ['scout'], []])
    expect(textOf('bots', 'scout', 'SOUL.md')).toBe('I am Scout')
    expect(JSON.parse(textOf('bots', 'scout', 'bot.json')).id).toBe(BOT_ID)
    await second.stop()

    const third = start()
    expect(await third.arrivals.cancel(move)).toBe('arrived')
    expect(await third.arrivals.arrive(move, input)).toBe('arrived')
    expect([third.live(), homes()]).toEqual([[[BOT_ID, 'Scout']], ['scout']])
    await third.bots.delete({ botId: BOT_ID, deleteFolder: true })
    await third.stop()

    const fourth = start()
    await fourth.arrivals.resume()
    expect([fourth.live(), homes()]).toEqual([[], []])
  })

  it('never arrives once cancelled, also when the cancel came first', async () => {
    const first = start()
    await arrive(first)
    expect(await first.arrivals.cancel(move)).toBe('cancelled')
    expect(await first.arrivals.cancel(otherMove)).toBe('cancelled')
    expect(waiting()).toEqual([])
    await first.stop()

    const second = start()
    for (const cancelled of [move, otherMove]) {
      expect(await second.arrivals.arrive(cancelled, input)).toBe('cancelled')
      expect(await second.arrivals.open(cancelled)).toBe('cancelled')
    }
    expect([second.live(), homes(), waiting()]).toEqual([[], [], []])
  })

  it.each(['its files', 'its workspace', 'its record'])(
    'goes live once at the next start when a stop cut it before %s',
    async (cut) => {
      const first = start()
      await arrive(first)
      const stopped = () => {
        throw new Error('stopped')
      }
      if (cut === 'its files') {
        first.deps.filesystem.writeText = async () => stopped()
      } else if (cut === 'its workspace') {
        first.deps.createFolderWorkspace = async () => stopped()
      } else {
        vi.spyOn(first.store, 'saveBot').mockImplementation(stopped)
      }
      expect(await first.arrivals.open(move)).toBe('absent')
      expect(await first.arrivals.cancel(move)).toBe('absent')
      expect(first.live()).toEqual([])
      await first.store.flushPendingOrThrowAsync()
      await first.stop()

      const second = start()
      await second.bots.create({ name: 'Scout', agent: 'codex' })
      await second.arrivals.resume()
      await second.arrivals.resume()
      expect(second.live()).toHaveLength(2)
      expect(second.live()).toContainEqual([BOT_ID, 'Scout 2'])
      expect([second.store.getFolderWorkspaces().length, homes().length]).toEqual([2, 2])
      const bot = second.bots.list().find(({ id }) => id === BOT_ID)
      const home = second.store
        .getFolderWorkspaces()
        .find(({ id }) => id === bot!.folderWorkspaceId)
      expect(home?.name).toBe('Scout 2')
      expect(textOf('bots', bot!.folder, 'SOUL.md')).toBe('I am Scout')
      expect(waiting()).toEqual([])
    }
  )

  it('leaves the folder alone that another bot has made in its place after a stop', async () => {
    const first = start()
    await arrive(first)
    first.deps.filesystem.writeText = async () => {
      throw new Error('stopped')
    }
    await first.arrivals.open(move)
    await first.stop()
    rmSync(join(root, 'bots', 'scout'), { recursive: true })

    const second = start()
    const other = await second.bots.create({ name: 'Scout', agent: 'codex' })
    await second.arrivals.resume()
    expect(JSON.parse(textOf('bots', 'scout', 'bot.json')).id).toBe(other.id)
    expect(second.live()).toEqual([[other.id, 'Scout']])
  })

  it('does not take the folder of a bot whose folder is missing', async () => {
    const first = start()
    const made = await first.bots.create({ name: 'Scout', agent: 'codex' })
    await first.bots.update(made.id, { name: 'Other' })
    rmSync(join(root, 'bots', made.folder), { recursive: true })
    await arrive(first)
    expect(await first.arrivals.open(move)).toBe('arrived')
    expect(first.bots.list().find(({ id }) => id === BOT_ID)?.folder).toBe('scout-2')
    expect(homes()).toEqual(['scout-2'])
  })

  it('does not go live on a decision that did not reach the disk', async () => {
    const first = start()
    const { store, arrivals } = first
    await arrive(first)
    let asked: Promise<unknown> | undefined
    failSaveOf(store, 'arrived', () => (asked = arrivals.decision(move)))
    await expect(arrivals.open(move)).rejects.toThrow('disk full')
    expect(await asked).toBe('absent')
    expect(first.live()).toEqual([])
    expect(await arrivals.cancel(move)).toBe('cancelled')
  })

  it('goes live only with the newest whole copy of its files', async () => {
    const first = start()
    const { arrivals } = first
    await arrivals.arrive(move, input)
    expect(await arrivals.open(move)).toBe('absent')
    await sendHome(first, 2, 'whole')
    const cut = arrivals.keepHome(move, 3, async (folder) => {
      mkdirSync(folder)
      writeFileSync(join(folder, 'SOUL.md'), 'half')
      throw new Error('stopped')
    })
    await expect(cut).rejects.toThrow('stopped')
    for (const late of [1, 2]) {
      await expect(sendHome(first, late, 'old')).rejects.toThrow('bot_move_changed')
    }
    const kept = () => first.store.parts.bots.getBotOfferRow('botArrival', move.moveId)?.home?.copy
    expect(kept()).toBe(2)
    const copies = () => readdirSync(join(root, 'arriving-bots', waiting()[0]!))
    expect(copies()).toEqual(['copy-2'])
    await sendHome(first, 3, 'newest')
    expect(copies()).toEqual(['copy-3'])
    expect(await arrivals.open(move)).toBe('arrived')
    expect(textOf('bots', 'scout', 'SOUL.md')).toBe('newest')
    await expect(sendHome(first, 4, 'late')).rejects.toThrow('bot_move_changed')
  })

  it('keeps nothing when its first save fails', async () => {
    const { store, arrivals } = start()
    failSaveOf(store, 'arriving')
    await expect(arrivals.arrive(move, input)).rejects.toThrow('disk full')
    expect(store.parts.bots.getBotOfferRow('botArrival', move.moveId)).toBeUndefined()
    expect(existsSync(join(root, 'arriving-bots'))).toBe(false)
  })

  it.skipIf(!canLink).each(['open', 'cancel'] as const)(
    'writes and deletes nothing through a link or in a folder that was there on %s',
    async (act) => {
      const outside = join(root, 'outside')
      const kept = join(root, 'bots', 'scout')
      for (const path of [outside, kept]) {
        mkdirSync(path, { recursive: true })
        writeFileSync(join(path, 'AGENTS.md'), 'mine')
        writeFileSync(join(path, 'bot.json'), JSON.stringify({ id: BOT_ID }))
      }
      const first = start()
      const folder = await arrive(first)
      symlinkSync(join(outside, 'AGENTS.md'), join(folder, 'AGENTS.md'))
      symlinkSync(join(outside, 'bot.json'), join(folder, 'bot.json'))
      symlinkSync(outside, join(folder, 'skills'))
      await first.arrivals[act](move)
      for (const path of [outside, kept]) {
        expect(readdirSync(path).sort()).toEqual(['AGENTS.md', 'bot.json'])
        expect(readFileSync(join(path, 'AGENTS.md'), 'utf8')).toBe('mine')
      }
      expect(JSON.parse(readFileSync(join(outside, 'bot.json'), 'utf8'))).toEqual({ id: BOT_ID })
      expect(homes()).toEqual(act === 'open' ? ['scout', 'scout-2'] : ['scout'])
      expect(waiting()).toEqual([])
    }
  )

  it('gives one bot and one move id to one arrival when several ask at once', async () => {
    const first = start()
    const { arrivals } = first
    const sameMove = { ...move, botId: 'd2c1b8ef-7a1f-4e1d-8b64-1ea06a105b22' }
    const asked = await Promise.allSettled(
      [move, sameMove, otherMove].map((each, index) =>
        arrivals.arrive(each, { ...input, name: `Scout ${index}` })
      )
    )
    expect(asked.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'rejected'])
    await expect(arrivals.cancel(sameMove)).rejects.toThrow('bot_move_conflict')
    for (const bad of [{ botId: '/../../outside' }, { botId: 'a'.repeat(300) }, { moveId: '' }]) {
      await expect(arrivals.arrive({ ...otherMove, ...bad }, input)).rejects.toThrow()
    }
    await sendHome(first, 1)
    expect([readdirSync(root).includes('outside'), waiting().length]).toEqual([false, 1])
    expect(await arrivals.open(move)).toBe('arrived')
    await expect(arrivals.arrive(otherMove, input)).rejects.toThrow('bot_move_bot_exists')
    expect(first.live()).toEqual([[BOT_ID, 'Scout 0']])
  })

  it('makes no room while this computer is signed out of Orca Cloud', async () => {
    const here = start()
    Object.assign(here.deps, { accountUserId: () => null })
    await expect(here.arrivals.arrive(move, input)).rejects.toThrow('bot_move_signed_out')
    expect(here.store.parts.bots.getBotArrivals()).toEqual([])
  })

  it('refuses a name or an id taken here before anything is decided', async () => {
    const first = start()
    const { store, bots, arrivals } = first
    await arrive(first)
    const made = await bots.create({ name: 'Scout', agent: 'codex' })
    await expect(arrivals.open(move)).rejects.toThrow('bot_name_taken')
    await bots.update(made.id, { name: 'Other' })
    store.saveBotOfferDraft({ ...made, id: BOT_ID, name: 'Offered' })
    await expect(arrivals.open(move)).rejects.toThrow('bot_move_bot_exists')
    expect(await arrivals.decision(move)).toBe('absent')
    expect(await arrivals.cancel(move)).toBe('cancelled')
    expect(store.getBotsIncludingPending().map(({ name }) => name)).toEqual(['Other', 'Offered'])
  })

  it.each(canLink ? ['a link', 'a file'] : ['a file'])(
    'refuses a memory that is %s while the move can still be called off',
    async (kind) => {
      const first = start()
      const memory = join(await arrive(first), 'memory')
      if (kind === 'a link') {
        symlinkSync(join(root, 'nowhere'), memory)
      } else {
        writeFileSync(memory, 'no folder')
      }
      await expect(first.arrivals.open(move)).rejects.toThrow('bot_move_folder_unusable')
      expect(await first.arrivals.cancel(move)).toBe('cancelled')
      expect([first.live(), homes(), waiting()]).toEqual([[], [], []])
    }
  )

  // Windows ignores a folder's mode, and root writes anyway.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a bots folder that nothing can be added to',
    async () => {
      const first = start()
      await arrive(first)
      chmodSync(join(root, 'bots'), 0o500)
      await expect(first.arrivals.open(move)).rejects.toThrow('bot_move_folder_unusable')
      chmodSync(join(root, 'bots'), 0o700)
      expect([waiting().length, homes()]).toEqual([1, []])
      expect(await first.arrivals.open(move)).toBe('arrived')
      expect([waiting(), homes()]).toEqual([[], ['scout']])
    }
  )

  it('refuses a name that would make the saved bot unreadable', async () => {
    const { store, arrivals } = start()
    for (const name of ['   ', 'two\nlines', 'a'.repeat(65)]) {
      await expect(arrivals.arrive(move, { ...input, name })).rejects.toThrow()
    }
    expect(store.parts.bots.getBotArrivals()).toEqual([])
  })

  it.skipIf(!canLink)('goes live when the bots folder is a link to another place', async () => {
    mkdirSync(join(root, 'elsewhere', 'real'), { recursive: true })
    symlinkSync(join(root, 'elsewhere', 'real'), join(root, 'bots'))
    const first = start()
    await arrive(first)
    expect(readdirSync(join(root, 'elsewhere')).sort()).toEqual(['arriving-bots', 'real'])
    expect(await first.arrivals.open(move)).toBe('arrived')
    expect(textOf('elsewhere', 'real', 'scout', 'SOUL.md')).toBe('I am Scout')
  })

  it('goes live without a chat that fails, and keeps that one until it is installed', async () => {
    const first = start()
    await arrive(first)
    const { moveId } = move
    // At once: neither may save a record without the other.
    await Promise.all(
      [chatOf('one', 'old'), chatOf('two')].map((c) => first.arrivals.keepChat(moveId, c, take))
    )
    await first.arrivals.keepChat(moveId, chatOf('one', 'new', 2), take)
    // A late second try of the older copy, whose sent file is still here; and another chat's file.
    for (const wrong of [chatOf('one', 'old'), chatOf('one', 'two', 3)]) {
      const late = first.arrivals.keepChat(moveId, wrong, take)
      await expect(late).rejects.toThrow('bot_move_changed')
    }
    const installed: string[] = []
    const install =
      (fails: string) =>
      async ({ sessionId }: ArrivedChat, file: string, worktree: string) => {
        if (sessionId === fails) {
          throw new Error('no room')
        }
        expect(worktree).toMatch(/^id:folder:/)
        installed.push(`${readFileSync(file, 'utf8')}, bots ${first.live().length}`)
      }
    const opened: string[] = []
    const openMovedCards = async () => void opened.push(installed.join())
    Object.assign(first.deps, { openMovedCards })
    first.deps.installArrivedChat = install('two')
    expect(await first.arrivals.open(move)).toBe('arrived')
    expect([first.live().length, installed]).toEqual([1, ['rows of new, bots 0']])
    expect([waiting().length, opened]).toEqual([1, []])
    await first.stop()

    const second = start()
    Object.assign(second.deps, { openMovedCards })
    second.deps.installArrivedChat = install('none')
    // Its file is damaged: only the same copy of this chat is taken again, also under the same name.
    const kept = join(root, 'arriving-bots', waiting()[0], 'chats', 'two')
    writeFileSync(kept, 'damaged')
    await second.arrivals.keepChat(moveId, chatOf('two'), take)
    expect(readFileSync(kept, 'utf8')).toBe('rows of two')
    rmSync(kept)
    for (const wrong of [chatOf('two', 'two', 2), chatOf('one', 'new', 2), chatOf('three')]) {
      const late = second.arrivals.keepChat(moveId, wrong, take)
      await expect(late).rejects.toThrow('bot_move_changed')
    }
    await second.arrivals.keepChat(moveId, chatOf('two', 'again'), take)
    const asked = [second.arrivals.settled(moveId), second.arrivals.settled(moveId)]
    expect(await Promise.all(asked)).toEqual([true, true])
    expect(installed).toEqual(['rows of new, bots 0', 'rows of again, bots 1'])
    expect(opened).toEqual([installed.join()])
    expect([second.live().length, waiting()]).toEqual([1, []])
    expect(second.store.parts.bots.getBotArrivals()).toEqual([])
  })

  it('leaves no chat file behind after a cancel, or once its bot is deleted here', async () => {
    const first = start()
    const { deps, arrivals } = first
    await arrivals.arrive(move, input)
    // A stop between a file and the save that names it.
    const keep = arrivals.keepChat(move.moveId, chatOf('one'), async (to) => {
      await take(to)
      throw new Error('stopped')
    })
    await expect(keep).rejects.toThrow('stopped')
    deps.installArrivedChat = async () => {
      throw new Error('no room')
    }
    expect(await arrivals.cancel(move)).toBe('cancelled')
    expect(waiting()).toEqual([])
    const late = arrivals.keepChat(move.moveId, chatOf('two'), take)
    await expect(late).rejects.toThrow('bot_move_changed')

    await arrivals.arrive(otherMove, input)
    await arrivals.keepHome(otherMove, 1, async (folder) => mkdirSync(folder))
    await arrivals.keepChat(otherMove.moveId, chatOf('one'), take)
    expect(await arrivals.open(otherMove)).toBe('arrived')
    expect(waiting()).toHaveLength(1)
    await first.bots.delete({ botId: BOT_ID, deleteFolder: true })
    await arrivals.resume()
    expect([waiting(), first.live()]).toEqual([[], []])
  })

  it('has not arrived until the bot itself is on disk, and then is there once', async () => {
    const first = start()
    await arrive(first)
    const flush = first.store.flushPendingOrThrowAsync
    let fail = true
    vi.spyOn(first.store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
      if (fail && first.store.getBots().length) {
        throw new Error('disk full')
      }
      return flush(...args)
    })
    expect(await first.arrivals.open(move)).toBe('absent')
    expect(await first.arrivals.settled(move.moveId)).toBe(false)
    expect(await first.arrivals.cancel(move)).toBe('absent')
    expect(first.live()).toEqual([])
    fail = false
    expect(await first.arrivals.settled(move.moveId)).toBe(true)
    await first.stop()
    expect(start().live()).toEqual([[BOT_ID, 'Scout']])
  })

  it.each(['open', 'cancel'] as const)(
    'acts on no %s whose save failed, also when a chat asks meanwhile',
    async (act) => {
      const first = start()
      const folder = await arrive(first)
      let asked: Promise<unknown> | undefined
      const state = act === 'open' ? 'arrived' : 'cancelled'
      failSaveOf(first.store, state, () => (asked = first.arrivals.settled(move.moveId)))
      await expect(first.arrivals[act](move)).rejects.toThrow('disk full')
      expect(await asked).toBe(false)
      expect([first.live(), homes(), existsSync(join(folder, 'SOUL.md'))]).toEqual([[], [], true])
      const other = act === 'open' ? 'cancel' : 'open'
      expect(await first.arrivals[other](move)).toBe(other === 'open' ? 'arrived' : 'cancelled')
    }
  )

  it('is there although Orca stopped once its files were gone, and its records are written once', async () => {
    const first = start()
    const written: string[] = []
    // Its automations: one that is due is skipped while there is no bot.
    const kept: [string, number][] = []
    const note = (what: string) => void kept.push([what, first.store.getBots().length])
    const keep = () => {
      note('keep')
      return () => note('undo')
    }
    const live = () => note('live')
    const writeMovedRecords = async (_move: typeof move, path: string) => {
      written.push(readFileSync(path, 'utf8'))
      note('written')
      return {
        settings: { paused: true, chatSessionId: 'its-home', avatarRevision: 2 },
        keep,
        live
      }
    }
    // A card whose bot isn't there is given up for good.
    const opened: string[][][] = []
    const openMovedCards = async () => void opened.push(first.live())
    Object.assign(first.deps, { writeMovedRecords, openMovedCards })
    await first.arrivals.arrive(move, input)
    await first.arrivals.keepHome(move, 1, async (folder, records) => {
      mkdirSync(folder)
      writeFileSync(join(folder, 'SOUL.md'), 'I am Scout')
      writeFileSync(records, 'its items')
    })
    first.deps.filesystem.removeTree = async (path) => {
      await localBotHomeFilesystem.removeTree(path)
      if (basename(path) === move.moveId) {
        throw new Error('stopped')
      }
    }
    const flush = first.store.flushPendingOrThrowAsync
    vi.spyOn(first.store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
      if (first.store.getBots().length && !kept.some(([what]) => what === 'undo')) {
        throw new Error('disk full')
      }
      return flush(...args)
    })
    expect(await first.arrivals.open(move)).toBe('absent')
    expect(await first.arrivals.settled(move.moveId)).toBe(true)
    expect(opened).toEqual([[[BOT_ID, 'Scout']]])
    expect(first.bots.list()).toMatchObject([{ paused: true, chatSessionId: 'its-home' }])
    expect(kept).toEqual([
      ['written', 0],
      ['keep', 1],
      ['undo', 0],
      ['written', 0],
      ['keep', 1],
      ['live', 1]
    ])
    // Else no picture can be given to it again.
    expect(JSON.parse(textOf('bots', 'scout', 'bot.json'))).toMatchObject({ avatarRevision: 2 })
    await first.stop()

    const second = start()
    Object.assign(second.deps, { writeMovedRecords })
    await second.arrivals.resume()
    expect([second.live(), homes(), written]).toEqual([
      [[BOT_ID, 'Scout']],
      ['scout'],
      ['its items', 'its items']
    ])
    const { path } = second.store.parts.bots.getBotOfferRow('botArrival', move.moveId)!
    expect(path).toBeUndefined()
  })

  // Else its old automations run beside the new ones, or the new ones never.
  it('comes back in place of what it left here, also when the first save fails', async () => {
    const to = start()
    const { store, arrivals } = to
    await arrive(to)
    await arrivals.open(move)
    const bot = store.getBots()[0]!
    const old = store.createAutomation({
      name: 'Each morning',
      prompt: 'Look',
      agentId: 'codex',
      bot: { botId: BOT_ID, runsIn: 'new', resultsTo: 'none' },
      projectId: '',
      workspaceMode: 'existing',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    })
    store.parts.bots.saveBotOfferRow('botDeparture', BOT_ID, { move, state: 'gone', bot })
    store.removeBot(bot)
    const work = {
      workspace: 'there',
      automations: [{ ...old, id: 'new', name: 'Each evening' }],
      runs: [],
      clocks: {},
      links: [],
      actsFor: {}
    }
    const actsFor = {
      listBotConversationActsFor: () => new Map(),
      recordBotConversationActsFor: () => {}
    }
    Object.assign(to.deps, {
      writeMovedRecords: async (
        _move: typeof move,
        _path: string,
        _chats: object,
        home: string
      ) => ({
        settings: {},
        keep: workHere({ store, actsFor }, BOT_ID, work, home),
        live: () => {}
      })
    })
    await arrivals.arrive(otherMove, input)
    await arrivals.keepHome(otherMove, 1, async (folder) => void mkdirSync(folder))
    const flush = store.flushPendingOrThrowAsync
    let failed = false
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
      if (!failed && store.getBots().length) {
        failed = true
        throw new Error('disk full')
      }
      return flush(...args)
    })
    expect(await arrivals.open(otherMove)).toBe('absent')
    const departure = () => store.parts.bots.getBotOfferRow('botDeparture', BOT_ID)?.state
    expect([failed, departure(), store.listAutomations(), to.live()]).toEqual([
      true,
      'gone',
      [],
      []
    ])
    store.parts.bots.saveBotOfferRow('botDeparture', BOT_ID)
    expect(store.listAutomations()).toMatchObject([{ id: old.id, nextRunAt: old.nextRunAt }])
    store.parts.bots.saveBotOfferRow('botDeparture', BOT_ID, { move, state: 'gone', bot })
    expect(await arrivals.open(otherMove)).toBe('arrived')
    expect([departure(), to.live()]).toEqual([undefined, [[BOT_ID, 'Scout']]])
    expect(store.listAutomations()).toMatchObject([{ id: 'new' }])
  })

  // The old computer hears from the cloud that the bot went: then it must be here, whatever got lost.
  it.each([
    { left: 'taken by this one', says: { state: 'taken', here: true }, ends: [[BOT_ID, 'Scout']] },
    { left: 'taken by another', says: { state: 'taken', here: false }, ends: [] },
    { left: 'called off', says: { state: 'cancelled', here: false }, ends: [] },
    { left: 'unknown to the cloud', says: { error: 'unknown_move' }, ends: [] }
  ])('hears at the next start that the move was $left', async ({ says, ends }) => {
    const first = start()
    await arrive(first)
    expect(await first.arrivals.take(move)).toBe('absent')
    // The old one's word alone decides nothing any more.
    expect(await first.arrivals.cancel(move)).toBe('absent')
    expect([first.live(), waiting().length]).toEqual([[], 1])
    await first.stop()
    await closeTestStores()

    const second = start(() => says)
    await second.arrivals.resume()
    await vi.waitFor(() => expect(second.store.parts.bots.getBotArrivals()).toEqual([]))
    expect([second.live(), waiting(), second.asked]).toEqual([ends, [], [undefined]])
    await second.stop()
    await closeTestStores()
    expect(start().live()).toEqual(ends)
  })

  it('asks again until the cloud answers, and takes nothing by asking', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      let answer: ReturnType<Says> = null
      const here = start(() => answer)
      await arrive(here)
      expect(await here.arrivals.take(move)).toBe('absent')
      await vi.waitFor(() => expect(here.asked).toEqual(['take', undefined]))
      answer = { state: 'open', here: false }
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
        expect(here.asked.length).toBeGreaterThan(2)
      })
      expect([here.live(), here.asked.filter(Boolean)]).toEqual([[], ['take']])
      answer = { state: 'taken', here: true }
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
        expect(here.live()).toEqual([[BOT_ID, 'Scout']])
      })
    } finally {
      vi.useRealTimers()
    }
  })

  // The cloud may have given the bot to this computer: then the checked copy is all there is of it.
  it('keeps the copy it asked with until the move is decided', async () => {
    let answer: ReturnType<Says> = null
    const here = start(() => answer)
    const installed: string[] = []
    here.deps.installArrivedChat = async (_chat, file) => void installed.push(textOfFile(file))
    await arrive(here)
    await here.arrivals.keepChat(move.moveId, chatOf('one'), take)
    expect(await here.arrivals.take(move)).toBe('absent')
    const changed = () => [
      sendHome(here, 2, 'I am broken'),
      here.arrivals.keepChat(move.moveId, chatOf('one', 'newer', 2), take),
      here.arrivals.keepChat(
        move.moveId,
        { ...chatOf('one', 'one', 2), file: { id: 'one', byteLength: 6, sha256: '' } },
        async (to) => writeFileSync(to, 'broken')
      )
    ]
    const refused = async () => {
      for (const done of await Promise.allSettled(changed())) {
        expect(String(done.status === 'rejected' && done.reason)).toContain('bot_move_changed')
      }
    }
    await refused()
    // A refusal now says nothing about the one before, whose answer was lost.
    answer = { error: 'not_yet' }
    expect(await here.arrivals.take(move)).toEqual({ refused: 'not_yet' })
    await refused()
    answer = { state: 'taken', here: true }
    expect(await here.arrivals.take(move)).toBe('arrived')
    expect([here.live(), textOf('bots', homes()[0]!, 'SOUL.md'), installed]).toEqual([
      [[BOT_ID, 'Scout']],
      'I am Scout',
      ['rows of one']
    ])
  })

  it('takes the bot only when the cloud gives it', async () => {
    let answer: ReturnType<Says> = { error: 'not_yet' }
    const here = start(() => answer)
    await expect(here.arrivals.take(move)).rejects.toThrow('bot_move_changed')
    await here.arrivals.arrive(move, input)
    await expect(here.arrivals.take(move)).rejects.toThrow('bot_move_changed')
    expect(here.asked).toEqual([])
    await sendHome(here, 1)
    expect(await here.arrivals.take(move)).toEqual({ refused: 'not_yet' })
    expect([here.live(), waiting().length]).toEqual([[], 1])
    // Refused for sure, so what changed since may still come.
    await sendHome(here, 2)
    answer = { state: 'taken', here: true }
    expect(await here.arrivals.take(move)).toBe('arrived')
    expect([here.live(), waiting()]).toEqual([[[BOT_ID, 'Scout']], []])
  })

  it('has its workspace on disk before a chat names it', async () => {
    const first = start()
    await arrive(first)
    await first.arrivals.keepChat(move.moveId, chatOf('one'), take)
    let named = ''
    first.deps.installArrivedChat = async (_chat, _file, worktree) => {
      named = worktree
      // Everything after this point is lost, as in a hard stop.
      await first.stop()
      throw new Error('stopped')
    }
    await first.arrivals.open(move)
    const second = start()
    second.deps.installArrivedChat = async (_chat, _file, worktree) => {
      expect(worktree).toBe(named)
    }
    await second.arrivals.resume()
    expect(named).toBe(`id:folder:${second.bots.list()[0]?.folderWorkspaceId}`)
  })
})
