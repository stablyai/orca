// Each bot's Google setup run on this computer, saved beside this runtime's data so it survives a
// restart. The bot moves it with `orca bot google-setup`; the owner's card answers change its path.
// Nothing a bot sends can hand itself the clicks back: only an owner answer leaves Guide me here.
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  GoogleSetupRunSchema,
  type GoogleSetupCard,
  type GoogleSetupRunMode,
  type GoogleSetupRun,
  type GoogleSetupStep,
  type GoogleSetupStepStatus
} from '../../shared/google/google-setup-run'
import type { GoogleServiceChoice } from '../../shared/google/google-scopes'
import { reserveGoogleSetupCards, confirmGoogleSetupCards } from './google-setup-card-delivery'
import type { GoogleSetupCardRef } from '../../shared/google/google-setup-card'
import { CoalescingFileWriter } from '../filesystem/coalescing-file-writer'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurable
} from '../filesystem/durable-file-write'
import { isPermissionError } from '../filesystem/permission-errors'
import { getDataFile } from '../persistence/loading-store/user-data-path'
import { grantDirAclAsync } from '../windows/windows-directory-acl'
import {
  GoogleSetupError,
  GoogleSetupOwnerCardError,
  isPersonOwnedStep,
  lateDone,
  startMode,
  type GoogleSetupActor
} from './google-setup-rules'
import { applyGoogleSetupChange } from './google-setup-run-changes'
import { revivedGoogleSetupRun } from './google-setup-revive'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export { GoogleSetupError, GoogleSetupOwnerCardError, isPersonOwnedStep, type GoogleSetupActor }

const FileSchema = lazyZodSchema(() =>
  z.object({ runs: z.record(z.string(), GoogleSetupRunSchema).default({}) })
)

export type GoogleSetupChange =
  | {
      action: 'start'
      mode?: GoogleSetupRunMode
      browserPageId?: string
      newApp?: true
      /** Whose Home Chat gets its cards: whoever started it. */
      home?: BotHomeOf
    }
  | {
      action: 'step'
      step: GoogleSetupStep
      status: Exclude<GoogleSetupStepStatus, 'needs-user'>
      note?: string
    }
  | { action: 'need-user'; step: GoogleSetupStep; note: string }
  | {
      action: 'set'
      account?: string
      accounts?: string[]
      kind?: 'work' | 'personal'
      projectId?: string
      services?: GoogleServiceChoice[]
      browserPageId?: string
    }
  | { action: 'answer'; card: GoogleSetupCard; values: string[] }
  | { action: 'done' }
  /** Orca's own reading that the key didn't arrive; never sent by a bot. */
  | { action: 'key-missed'; reason?: string }
  /** Orca's own reading that a working sign-in shows these steps finished; never sent by a bot. */
  | { action: 'finished-outside'; steps: GoogleSetupStep[] }
  | { action: 'fail'; error: string }
  | { action: 'cancel'; runId?: string }

export class GoogleSetupRuns {
  private runs: Record<string, GoogleSetupRun> | null = null
  private loading: Promise<void> | null = null
  private staleTempsSwept = false
  private readonly listeners = new Set<(run: GoogleSetupRun) => void>()
  private readonly writer = new CoalescingFileWriter<Record<string, GoogleSetupRun>>((runs) =>
    this.commit(runs)
  )

  constructor(
    private readonly path: () => string = () =>
      join(dirname(getDataFile()), 'orca-google-setup-runs.json'),
    private readonly now: () => number = Date.now
  ) {}

  /** Reads the file once off the event loop; a synchronous caller that ran first wins. */
  load(): Promise<void> {
    if (this.runs !== null) {
      return Promise.resolve()
    }
    this.loading ??= readFile(this.path(), 'utf-8')
      .then(
        (text) => FileSchema.parse(JSON.parse(text)).runs,
        () => ({})
      )
      .catch(() => ({}))
      .then((runs) => {
        this.runs ??= runs
      })
    return this.loading
  }

  /** True once every queued write has landed on disk; false on the first failed attempt. */
  landed(): Promise<boolean> {
    return this.writer.landed()
  }

  /** Flushes any queued write for shutdown. */
  settled(): Promise<void> {
    return this.writer.settled()
  }

  /** Drops a deleted bot's run. */
  forget(botId: string): void {
    const runs = this.all()
    if (!(botId in runs)) {
      return
    }
    const { [botId]: _gone, ...rest } = runs
    this.storeRuns(rest)
  }

  get(botId: string): GoogleSetupRun | null {
    return this.all()[botId] ?? null
  }

  list(): GoogleSetupRun[] {
    return Object.values(this.all())
  }

  stampCards(botId: string, chat: string, refs: GoogleSetupCardRef[]): GoogleSetupCardRef[] {
    const run = this.get(botId)
    if (!run || refs.some((ref) => ref.runId !== run.id)) {
      return []
    }
    const { next, cards, changed } = reserveGoogleSetupCards(run, chat, refs)
    if (changed) {
      // Only internal cardWrites / initial 0-copy entries changed; clients wait for delivery.
      this.storeRuns({ ...this.all(), [botId]: next })
    }
    return cards
  }

  rememberCardChats(refs: readonly GoogleSetupCardRef[], chat: string): void {
    if (refs.length === 0) {
      return
    }
    const { botId, runId } = refs[0]
    const run = this.get(botId)
    if (!run || run.id !== runId) {
      return
    }
    const matching = refs.filter((ref) => ref.botId === botId && ref.runId === runId)
    const confirmed = confirmGoogleSetupCards(run, chat, matching)
    if (!confirmed) {
      return
    }
    // The journal commit survives a failed receipt write; CoalescingFileWriter retries off-thread.
    this.storeRuns({ ...this.all(), [botId]: confirmed.next })
    if (confirmed.replaced) {
      this.notify(confirmed.next)
    }
  }

  /** Stamps a run started before its Home was kept; a stamped run keeps its own. */
  stampHome(botId: string, home: BotHomeOf): void {
    const current = this.get(botId)
    if (current && !current.home) {
      this.save({ ...current, home })
    }
  }

  /** Called after every change, with the run as saved. */
  onChange(listener: (run: GoogleSetupRun) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  apply(botId: string, actor: GoogleSetupActor, change: GoogleSetupChange): GoogleSetupRun {
    const now = this.now()
    const current = this.get(botId)
    if (change.action === 'start') {
      // A bot resumes a running setup rather than restarting it, which could lift Guide me here.
      // A new-app start only marks it: a running setup already makes its own app, and a key saved during it counts.
      // One that imported the team's file makes none, so a new app starts over.
      const imported = current?.answers.path?.values[0] === 'import'
      if (
        current?.state === 'running' &&
        (actor === 'bot' || change.newApp) &&
        !(change.newApp && imported)
      ) {
        return change.newApp && !current.newApp
          ? this.save({ ...current, newApp: true, updatedAt: now, revision: current.revision + 1 })
          : current
      }
      return this.save({
        id: randomUUID(),
        botId,
        state: 'running',
        mode: startMode(actor, change.mode),
        steps: {},
        answers: {},
        ...(change.browserPageId ? { browserPageId: change.browserPageId } : {}),
        ...(change.newApp ? { newApp: true } : {}),
        ...(change.home ? { home: change.home } : {}),
        startedAt: now,
        updatedAt: now,
        revision: (current?.revision ?? 0) + 1
      })
    }
    const revived = current ? revivedGoogleSetupRun(current, actor, change, now) : null
    if (revived) {
      return this.save(revived)
    }
    // A second Stop (a double click, another device) is already done; a late one for an older run
    // leaves the current one alone.
    if (
      change.action === 'cancel' &&
      actor === 'owner' &&
      current &&
      (current.state === 'cancelled' || (change.runId !== undefined && change.runId !== current.id))
    ) {
      return current
    }
    if (current?.state === 'cancelled') {
      throw new GoogleSetupError(
        'Your owner stopped this Google setup. Start it again only if they ask.'
      )
    }
    if (current?.state === 'done' && lateDone(change)) {
      return current
    }
    if (current?.state !== 'running') {
      throw new GoogleSetupError(
        'No Google setup is running for this bot. Start one with `orca bot google-setup start`.'
      )
    }
    const next: GoogleSetupRun = structuredClone(current)
    applyGoogleSetupChange(next, actor, change, now)
    next.updatedAt = now
    next.revision = current.revision + 1
    return this.save(next)
  }

  private all(): Record<string, GoogleSetupRun> {
    if (!this.runs) {
      try {
        this.runs = FileSchema.parse(JSON.parse(readFileSync(this.path(), 'utf-8'))).runs
      } catch {
        this.runs = {}
      }
    }
    return this.runs
  }

  private storeRuns(runs: Record<string, GoogleSetupRun>): void {
    this.runs = runs
    this.writer.save(runs)
  }

  private async commit(runs: Record<string, GoogleSetupRun>): Promise<boolean> {
    const target = this.path()
    const dir = dirname(target)
    const payload = `${JSON.stringify({ runs })}\n`
    if (!this.staleTempsSwept) {
      this.staleTempsSwept = true
      await removeStaleDurableWriteTempFiles(target)
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await mkdir(dir, { recursive: true })
        await writeFileDurable(durableWriteTempPath(target), target, payload)
        return true
      } catch (error) {
        if (attempt > 0 || process.platform !== 'win32' || !isPermissionError(error)) {
          console.warn('[bots] could not save Google setup runs', error)
          return false
        }
        try {
          // Chromium can reset inherited userData ACLs after startup; repair the parent and retry once.
          await grantDirAclAsync(dir)
        } catch {
          console.warn('[bots] could not save Google setup runs', error)
          return false
        }
      }
    }
    return false
  }

  private save(run: GoogleSetupRun): GoogleSetupRun {
    this.storeRuns({ ...this.all(), [run.botId]: run })
    return this.notify(run)
  }

  private notify(run: GoogleSetupRun): GoogleSetupRun {
    this.listeners.forEach((listener) => listener(run))
    return run
  }
}

let installed: GoogleSetupRuns | null = null

/** This runtime's setup runs, created on first use. */
export function googleSetupRuns(): GoogleSetupRuns {
  installed ??= new GoogleSetupRuns()
  return installed
}

/** Flushes any queued Google setup runs write during shutdown without initializing the store. */
export function settleGoogleSetupRuns(): Promise<void> {
  return installed ? installed.settled() : Promise.resolve()
}
