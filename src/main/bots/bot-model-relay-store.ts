import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RelaySlot } from '#shared/bots/bot-model-relay'
import {
  BotModelRelayRuntimeStateSchema,
  BotModelRelayStoreFileSchema,
  emptyRelayState,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'

export function modelRelayStoreFile(userDataPath: string): string {
  return join(userDataPath, 'bot-model-relay.json')
}

export type ModelRelayStoreIo = {
  read?: () => string | null
  readAsync?: () => Promise<string | null>
  write: (text: string) => Promise<void>
}

async function writeTextAtomically(filePath: string, text: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(tempPath, text, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

/** Resolved per use: the runtime exists before its profile directory is known. */
export function modelRelayFileIo(path: () => string): ModelRelayStoreIo {
  return {
    readAsync: async () => {
      try {
        return await readFile(path(), 'utf8')
      } catch {
        return null
      }
    },
    write: (text) => writeTextAtomically(path(), text)
  }
}

function parseStoreStates(text: string | null): Map<string, BotModelRelayRuntimeState> {
  let parsed: ReturnType<typeof BotModelRelayStoreFileSchema.parse> | null = null
  try {
    parsed = text ? BotModelRelayStoreFileSchema.parse(JSON.parse(text)) : null
  } catch (error) {
    console.warn('[bots] model relay state unreadable; starting fresh', error)
  }
  return new Map(Object.entries(parsed?.bots ?? {}))
}

/** Per-bot relay runtime state kept host-local beside the profile, never in the shared bot record. */
export class BotModelRelayStore {
  private states: Map<string, BotModelRelayRuntimeState> | null = null
  private hydrated = false
  private hydrating: Promise<boolean> | null = null
  private readonly mutatedIds = new Set<string>()
  private writing: Promise<void> = Promise.resolve()
  private saveQueued = false
  private changeListener: (() => void) | null = null

  constructor(
    private readonly io: ModelRelayStoreIo,
    private readonly now: () => number = Date.now
  ) {}

  setChangeListener(listener: (() => void) | null): void {
    this.changeListener = listener
  }

  /** Loads persisted state asynchronously when the IO backend is async-only; no-op once hydrated. */
  hydrate(): Promise<boolean> {
    if (this.hydrated) {
      return Promise.resolve(false)
    }
    if (this.io.read && !this.io.readAsync) {
      this.all()
      this.hydrated = true
      return Promise.resolve(false)
    }
    if (this.hydrating) {
      return this.hydrating
    }
    const readAsync = this.io.readAsync
    if (!readAsync) {
      this.hydrated = true
      return Promise.resolve(false)
    }
    this.hydrating = readAsync()
      .then((text) => {
        const loaded = parseStoreStates(text)
        const current = this.all()
        let merged = false
        for (const [botId, state] of loaded) {
          if (!this.mutatedIds.has(botId) && !current.has(botId)) {
            current.set(botId, state)
            merged = true
          }
        }
        this.hydrated = true
        this.hydrating = null
        if (merged) {
          this.changeListener?.()
        }
        return merged
      })
      .catch((error: unknown) => {
        console.warn('[bots] could not hydrate model relay state', error)
        this.hydrated = true
        this.hydrating = null
        return false
      })
    return this.hydrating
  }

  needsTicker(): boolean {
    return this.nextWakeAt() !== null
  }

  isHydrated(): boolean {
    return this.hydrated
  }

  /** Earliest upcoming cooldown deadline across all bots, or null when idle. */
  nextWakeAt(): number | null {
    let earliest: number | null = null
    for (const state of this.all().values()) {
      for (const cooldown of Object.values(state.cooldowns ?? {})) {
        if (earliest === null || cooldown.until < earliest) {
          earliest = cooldown.until
        }
      }
    }
    return earliest
  }

  private changed(): void {
    this.save()
    this.changeListener?.()
  }

  private all(): Map<string, BotModelRelayRuntimeState> {
    if (!this.states) {
      if (this.io.read) {
        this.states = parseStoreStates(this.io.read())
        this.hydrated = true
      } else {
        this.states = new Map()
      }
    }
    return this.states
  }

  get(botId: string): BotModelRelayRuntimeState {
    return this.all().get(botId) ?? emptyRelayState(botId, this.now())
  }

  peek(botId: string): BotModelRelayRuntimeState | undefined {
    return this.all().get(botId)
  }

  /** Applies a change, writes only when the state changed, and returns the saved state. */
  update(
    botId: string,
    change: (state: BotModelRelayRuntimeState) => BotModelRelayRuntimeState
  ): BotModelRelayRuntimeState {
    const before = this.get(botId)
    const draft = change(before)
    if (draft === before) {
      return before
    }
    const next = BotModelRelayRuntimeStateSchema.parse({ ...draft, botId })
    this.mutatedIds.add(botId)
    this.all().set(botId, next)
    this.changed()
    return next
  }

  forget(botId: string): boolean {
    this.mutatedIds.add(botId)
    if (!this.all().delete(botId)) {
      return false
    }
    this.changed()
    return true
  }

  /** Drops state of bots that are no longer on this host. */
  retain(botIds: ReadonlySet<string>): void {
    let changed = false
    for (const botId of this.all().keys()) {
      if (!botIds.has(botId)) {
        this.mutatedIds.add(botId)
        this.all().delete(botId)
        changed = true
      }
    }
    if (changed) {
      this.changed()
    }
  }

  flushed(): Promise<void> {
    return this.writing
  }

  private save(): void {
    if (this.saveQueued) {
      return
    }
    this.saveQueued = true
    this.writing = this.writing
      .then(async () => {
        if (!this.hydrated) {
          await this.hydrate()
        }
        this.saveQueued = false
        await this.io.write(JSON.stringify({ version: 1, bots: Object.fromEntries(this.all()) }))
      })
      .catch((error: unknown) => {
        this.saveQueued = false
        console.warn('[bots] could not save model relay state', error)
      })
  }
}

export function relaySlotsForCooldowns(
  state: BotModelRelayRuntimeState
): Partial<Record<RelaySlot, { until: number }>> {
  const result: Partial<Record<RelaySlot, { until: number }>> = {}
  for (const [key, cooldown] of Object.entries(state.cooldowns ?? {})) {
    const slot = Number(key)
    if (slot === 1 || slot === 2 || slot === 3) {
      result[slot] = { until: cooldown.until }
    }
  }
  return result
}
