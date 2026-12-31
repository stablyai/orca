// Drives a move from the computer that holds the pairings. Every step is safe to ask for again, so a
// move that stopped (a lost connection, a restart) runs from the top and passes what is done. The
// old computer's commit is the only point of return: before it a cancel puts the bot back where it
// was, after it the move only goes forward.
import { randomUUID } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import {
  BOT_MOVE_STEPS,
  BotMoveLeftoverSchema,
  type BotMoveProgress,
  type BotMoveStep
} from '#shared/bots/moving/bot-move'
import {
  BotMoveSettingsSchema,
  type BotMovePeerInput,
  type BotMoveStartInput
} from '#shared/bots/moving/bot-move-params'
import { errorMessage } from '#shared/errors/error-message'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { checkBotMove } from './bot-move-check'
import { askBotMovePeer } from './bot-move-endpoint'
import { botMoveFolder, botMovesFolder } from './bot-move-folders'
import type { BotMovePeerReply } from './bot-move-peer-replies'
import { readBotMoveRecord, writeBotMoveRecord } from './bot-move-record-file'
import { BotMoveRefusal } from './bot-move-refusal'

const RECORD = 'drive.json'
const POLL_MS = 1000
const RETRY_MS = [5_000, 15_000, 30_000, 60_000] as const
/** Packages made again because the bot changed before its commit, in one run. */
const MAX_REPACKS = 5
/** A canceled move's folder, and one whose kept copy the bot came back to replace, stay this long. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000

/** What an earlier move of the bot left on a computer. */
const KeptCopySchema = lazyZodSchema(() =>
  z.object({ moveId: z.uuid(), computer: z.string().nullable() })
)

const DriveSchema = lazyZodSchema(() =>
  z.object({
    id: z.uuid(),
    botId: z.string(),
    from: z.string().nullable(),
    to: z.string().nullable(),
    fromName: z.string(),
    toName: z.string(),
    targetPlatform: z.string(),
    settings: BotMoveSettingsSchema,
    wasPaused: z.boolean(),
    schedulesOn: z.boolean(),
    step: z.enum(BOT_MOVE_STEPS),
    newBotId: z.string().nullable(),
    totalBytes: z.number(),
    leftovers: z.array(BotMoveLeftoverSchema),
    committed: z.boolean(),
    cancelRequested: z.boolean(),
    /** The old computer has its bot back; only the new one's half-made bot is left to remove. */
    released: z.boolean(),
    done: z.boolean(),
    keptAt: z.number().optional(),
    /** The copies earlier moves left: those the bot replaces by coming back, and the others. */
    replaces: z.array(KeptCopySchema).default([]),
    keeps: z.array(KeptCopySchema).default([])
  })
)
type Drive = z.infer<typeof DriveSchema>

class BotMoveCanceled extends Error {}

export class BotMoveDriver {
  private readonly drives = new Map<string, Drive>()
  private readonly running = new Set<string>()
  private readonly sent = new Map<string, number>()
  private readonly errors = new Map<string, NonNullable<BotMoveProgress['error']>>()
  private readonly failures = new Map<string, number>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private loading: Promise<void> | null = null

  constructor(private readonly runtime: OrcaRuntimeService) {}

  /** Moves a restart interrupted go on; once per process. */
  resume(): Promise<void> {
    this.loading ??= this.load().catch((error: unknown) => {
      this.loading = null
      throw error
    })
    return this.loading
  }

  private async load(): Promise<void> {
    for (const id of await readdir(botMovesFolder()).catch(() => [])) {
      const drive = await readBotMoveRecord(id, RECORD, DriveSchema).catch((error: unknown) => {
        console.warn('[bots] a move’s record couldn’t be read:', id, error)
        return undefined
      })
      if (drive) {
        this.drives.set(id, drive)
        this.run(id)
      } else if (drive === null && (await isExpired(id))) {
        await rm(botMoveFolder(id), { recursive: true, force: true })
      }
    }
  }

  async list(): Promise<BotMoveProgress[]> {
    await this.resume()
    return [...this.drives.values()]
      .filter((drive) => !drive.released)
      .map((drive) => this.progressOf(drive))
  }

  private progressOf(drive: Drive): BotMoveProgress {
    const error = this.errors.get(drive.id)
    return {
      id: drive.id,
      botId: drive.botId,
      from: drive.from,
      to: drive.to,
      fromName: drive.fromName,
      toName: drive.toName,
      newBotId: drive.newBotId,
      state: drive.done
        ? 'done'
        : drive.cancelRequested
          ? 'cancelling'
          : error
            ? 'interrupted'
            : 'moving',
      step: drive.step,
      sentBytes: this.sent.get(drive.id) ?? (drive.committed ? drive.totalBytes : 0),
      totalBytes: drive.totalBytes,
      committed: drive.committed,
      ...(drive.keptAt === undefined ? {} : { keptAt: drive.keptAt }),
      ...(drive.replaces.length > 0 ? { back: true as const } : {}),
      ...(error ? { error } : {}),
      leftovers: drive.leftovers
    }
  }

  async start(input: BotMoveStartInput): Promise<BotMoveProgress> {
    await this.resume()
    if (input.from === input.to) {
      throw new BotMoveRefusal('The bot is already on that computer.')
    }
    const checked = await checkBotMove(this.runtime, input)
    const { source, target } = checked
    if (checked.problems.length > 0 || !source || !target) {
      throw new BotMoveRefusal('The bot can’t move right now. Check again to see why.')
    }
    const moving = [...this.drives.values()].some(
      (drive) => drive.botId === input.botId && !drive.done && !drive.released
    )
    if (moving) {
      throw new BotMoveRefusal('The bot is already moving.')
    }
    const id = randomUUID()
    const kept = this.movesHere(input.botId, input.from).flatMap((drive) => [
      ...drive.keeps,
      { moveId: drive.id, computer: drive.from }
    ])
    const drive: Drive = {
      id,
      ...input,
      fromName: await this.nameOf(input.from, source.name),
      toName: await this.nameOf(input.to, target.name),
      targetPlatform: target.platform,
      settings: source.settings,
      wasPaused: source.wasPaused,
      step: 'stop',
      newBotId: null,
      totalBytes: source.contents.bytes,
      leftovers: source.leftovers,
      committed: false,
      cancelRequested: false,
      released: false,
      done: false,
      replaces: kept.filter(({ computer }) => computer === input.to),
      keeps: kept.filter(({ computer }) => computer !== input.to)
    }
    this.drives.set(id, drive)
    await this.save(drive)
    this.run(id)
    return this.progressOf(drive)
  }

  /** The finished moves that brought the bot to the computer; the next one takes their place. */
  private movesHere(botId: string, computer: string | null): Drive[] {
    return [...this.drives.values()].filter(
      (drive) => drive.done && drive.newBotId === botId && drive.to === computer
    )
  }

  /** Drops the drive's record only: what its computers keep of the move stays. */
  private async forget(moveId: string): Promise<void> {
    this.drives.delete(moveId)
    await rm(join(botMoveFolder(moveId), RECORD), { force: true })
  }

  /** A paired server by the name its owner gave it. */
  private async nameOf(computer: string | null, own: string): Promise<string> {
    if (computer === null) {
      return own
    }
    const server = await this.runtime.parts.orchestration.resolveOrchestrationWorkerServer(computer)
    if (server.sharedHost) {
      throw new BotMoveRefusal('A bot can only move between your own computers.')
    }
    return server.name
  }

  async act(moveId: string, action: 'retry' | 'cancel' | 'dismiss'): Promise<void> {
    await this.resume()
    const drive = this.drives.get(moveId)
    if (!drive) {
      return
    }
    if (action === 'dismiss') {
      if (drive.done) {
        drive.leftovers = []
        await this.save(drive)
      }
      return
    }
    if (action === 'cancel' && !drive.committed && !drive.done) {
      drive.cancelRequested = true
      await this.save(drive)
    }
    this.run(moveId)
  }

  private save(drive: Drive): Promise<void> {
    return writeBotMoveRecord(drive.id, RECORD, drive)
  }

  /** Runs the move unless it is running; one that lost its connection tries again by itself. */
  private run(moveId: string): void {
    const drive = this.drives.get(moveId)
    if (!drive || drive.done || this.running.has(moveId)) {
      return
    }
    clearTimeout(this.timers.get(moveId))
    this.running.add(moveId)
    this.errors.delete(moveId)
    const work = async () => {
      try {
        if (!drive.cancelRequested) {
          await this.goForward(drive)
        }
      } catch (error) {
        if (!(error instanceof BotMoveCanceled)) {
          throw error
        }
      }
      if (drive.cancelRequested && !drive.done) {
        await this.goBack(drive)
      }
    }
    void work()
      .then(() => {
        this.failures.delete(moveId)
        this.running.delete(moveId)
      })
      .catch((error: unknown) => {
        this.running.delete(moveId)
        // A cancel asked for as the step failed still has its turn.
        if (drive.cancelRequested && !drive.released && !this.failures.has(moveId)) {
          this.failures.set(moveId, 1)
          this.run(moveId)
          return
        }
        this.interrupted(drive, error)
      })
  }

  private interrupted(drive: Drive, error: unknown): void {
    const refused = error instanceof BotMoveRefusal
    console.warn('[bots] a move stopped:', drive.id, drive.step, error)
    this.errors.set(drive.id, {
      kind: refused ? 'refused' : 'connection',
      text: errorMessage(error),
      retrying: !refused || drive.committed || drive.cancelRequested
    })
    const failed = this.failures.get(drive.id) ?? 0
    this.failures.set(drive.id, failed + 1)
    if (!refused || drive.committed || drive.cancelRequested) {
      const timer = setTimeout(
        () => this.run(drive.id),
        RETRY_MS[Math.min(failed, RETRY_MS.length - 1)]
      )
      timer.unref()
      this.timers.set(drive.id, timer)
    }
  }

  private async setStep(drive: Drive, step: BotMoveStep): Promise<void> {
    this.failures.delete(drive.id)
    if (drive.step !== step) {
      drive.step = step
      await this.save(drive)
    }
  }

  /** A call the owner's cancel can stop; nothing after the commit is one. */
  private async ask<Input extends BotMovePeerInput>(
    drive: Drive,
    side: 'from' | 'to',
    input: Input
  ): Promise<BotMovePeerReply<Input['action']>> {
    if (drive.cancelRequested && !drive.committed) {
      throw new BotMoveCanceled()
    }
    return askBotMovePeer(this.runtime, drive[side], input)
  }

  private async until<T>(step: () => Promise<T | null>): Promise<T> {
    for (;;) {
      const value = await step()
      if (value !== null) {
        return value
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
  }

  private async goForward(drive: Drive): Promise<void> {
    for (let packs = 0; !drive.committed; packs += 1) {
      if (packs > MAX_REPACKS) {
        throw new BotMoveRefusal('The bot’s files keep changing. Close what is using them.')
      }
      await this.handOver(drive)
    }
    const { id: moveId, schedulesOn } = drive
    await this.setStep(drive, 'start')
    await this.ask(drive, 'to', {
      action: 'to-start',
      moveId,
      schedulesOn,
      ...(drive.replaces.length > 0 ? { replaces: drive.replaces.map((copy) => copy.moveId) } : {})
    })
    await this.ask(drive, 'from', { action: 'from-finish', moveId })
    for (const { id } of this.movesHere(drive.botId, drive.from)) {
      await this.forget(id)
    }
    drive.done = true
    await this.save(drive)
  }

  /** Everything up to the commit, which fails quietly when the bot changed since it was packed. */
  private async handOver(drive: Drive): Promise<void> {
    const { id: moveId, botId } = drive
    await this.setStep(drive, 'stop')
    await this.until(async () => {
      const { idle } = await this.ask(drive, 'from', {
        action: 'from-stop',
        moveId,
        botId,
        peer: drive.toName
      })
      return idle || null
    })
    const made = await this.ask(drive, 'to', {
      action: 'to-create',
      moveId,
      peer: drive.fromName,
      settings: drive.settings,
      wasPaused: drive.wasPaused
    })
    drive.newBotId = made.botId
    await this.setStep(drive, 'pack')
    const packed = await this.until(() =>
      this.ask(drive, 'from', {
        action: 'from-pack',
        moveId,
        targetPlatform: drive.targetPlatform
      })
    )
    const { sha256, key, bytes } = packed
    drive.totalBytes = bytes
    drive.leftovers = packed.leftovers
    await this.setStep(drive, 'send')
    await this.send(drive, { sha256, key, bytes })
    await this.setStep(drive, 'install')
    await this.until(() => this.ask(drive, 'to', { action: 'to-install', moveId }))
    const { committed } = await this.ask(drive, 'from', { action: 'from-commit', moveId, sha256 })
    if (committed) {
      await this.passCommit(drive)
    }
  }

  private async passCommit(drive: Drive): Promise<void> {
    drive.committed = true
    drive.cancelRequested = false
    drive.keptAt = Date.now()
    await this.save(drive)
  }

  private async send(
    drive: Drive,
    packed: { sha256: string; key: string; bytes: number }
  ): Promise<void> {
    const { id: moveId } = drive
    let { received } = await this.ask(drive, 'to', { action: 'to-offer', moveId, ...packed })
    let stalls = 0
    while (received < packed.bytes) {
      this.sent.set(moveId, received)
      const { data } = await this.ask(drive, 'from', {
        action: 'from-read',
        moveId,
        offset: received
      })
      const next = await this.ask(drive, 'to', {
        action: 'to-write',
        moveId,
        offset: received,
        data
      })
      stalls = next.received > received ? 0 : stalls + 1
      if (stalls >= 3) {
        throw new Error('The new computer stopped taking the package.')
      }
      received = next.received
    }
    this.sent.set(moveId, packed.bytes)
  }

  /** The old computer first: the new one never starts without the commit this rules out. */
  private async goBack(drive: Drive): Promise<void> {
    const { id: moveId } = drive
    if (!drive.released) {
      const { canceled } = await askBotMovePeer(this.runtime, drive.from, {
        action: 'from-cancel',
        moveId
      })
      if (!canceled) {
        // The commit's answer was lost: the bot is already the new computer's.
        await this.passCommit(drive)
        return this.goForward(drive)
      }
      drive.released = true
      await this.save(drive)
    }
    await askBotMovePeer(this.runtime, drive.to, { action: 'to-abandon', moveId })
    await this.forget(moveId)
  }
}

/** Only a folder this computer needs no more is ever removed: what it keeps of a bot that left stays
 *  until the bot comes back. */
async function isExpired(moveId: string): Promise<boolean> {
  const info = await stat(botMoveFolder(moveId)).catch(() => null)
  if (!info || Date.now() - info.mtimeMs < KEEP_MS) {
    return false
  }
  const { BotMoveSourceStateSchema } = await import('./bot-move-source')
  const { readBotMoveTargetState } = await import('./bot-move-target-state')
  try {
    const from = await readBotMoveRecord(moveId, 'from.json', BotMoveSourceStateSchema)
    const to = await readBotMoveTargetState(moveId)
    return (
      (from !== null || to !== null) &&
      (!from || from.replaced === true || from.canceled === true) &&
      (!to || to.started === true || to.abandoned === true)
    )
  } catch {
    return false
  }
}

const drivers = new WeakMap<OrcaRuntimeService, BotMoveDriver>()

export function runtimeBotMoves(runtime: OrcaRuntimeService): BotMoveDriver {
  let driver = drivers.get(runtime)
  if (!driver) {
    driver = new BotMoveDriver(runtime)
    drivers.set(runtime, driver)
  }
  return driver
}
