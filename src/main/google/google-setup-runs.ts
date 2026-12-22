// Each bot's Google setup run on this computer, saved beside this runtime's data so it survives a
// restart. The bot moves it with `orca bot google-setup`; the owner's card answers change its path.
// Nothing a bot sends can hand itself the clicks back: only an owner answer leaves Guide me here.
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  GoogleSetupCard,
  GoogleSetupRunMode,
  GoogleSetupRun,
  GoogleSetupStep,
  GoogleSetupStepStatus
} from '../../shared/google/google-setup-run'
import type { GoogleServiceChoice } from '../../shared/google/google-scopes'
import { reserveGoogleSetupCards, confirmGoogleSetupCards } from './google-setup-card-delivery'
import type { GoogleSetupCardRef } from '../../shared/google/google-setup-card'
import { GoogleSetupRunFile } from './google-setup-run-file'
import { getDataFile } from '../persistence/loading-store/user-data-path'
import {
  botClicks,
  GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE,
  GoogleSetupError,
  GoogleSetupOwnerCardError,
  isPersonOwnedStep,
  lateDone,
  PERSON_FINISHES,
  recordAnswer,
  startMode,
  type GoogleSetupActor
} from './google-setup-rules'
import { revivedGoogleSetupRun } from './google-setup-revive'

export { GoogleSetupError, GoogleSetupOwnerCardError, isPersonOwnedStep, type GoogleSetupActor }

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
  private readonly file = new GoogleSetupRunFile(
    () => this.path(),
    () => readFileSync(this.path(), 'utf-8')
  )
  private readonly forgetListeners = new Set<(botId: string) => void>()

  constructor(
    private readonly path: () => string = () =>
      join(dirname(getDataFile()), 'orca-google-setup-runs.json'),
    private readonly now: () => number = Date.now
  ) {}

  load(botId?: string): Promise<void> {
    return this.file.load(botId)
  }

  requireSaved(botId?: string): Promise<void> {
    return this.file.requireSaved(botId)
  }

  trackDelivery(delivery: Promise<void>): void {
    this.file.trackDelivery(delivery)
  }

  settled(): Promise<void> {
    return this.file.settled()
  }

  /** Drops a deleted bot's run. */
  async forget(botId: string): Promise<void> {
    await this.load()
    const runs = this.file.all()
    if (botId in runs) {
      const { [botId]: _gone, ...rest } = runs
      this.file.save(rest, { decision: botId })
    }
    await this.requireSaved(botId)
    if (botId in runs && !this.get(botId)) {
      this.forgetListeners.forEach((listener) => listener(botId))
    }
  }

  get(botId: string): GoogleSetupRun | null {
    return this.file.all()[botId] ?? null
  }

  list(): GoogleSetupRun[] {
    return Object.values(this.file.all())
  }

  stampCards(botId: string, chat: string, refs: GoogleSetupCardRef[]): GoogleSetupCardRef[] {
    const run = this.get(botId)
    if (!run || refs.some((ref) => ref.runId !== run.id)) {
      return []
    }
    const { next, cards, changed } = reserveGoogleSetupCards(run, chat, refs)
    if (changed) {
      // Only internal cardWrites / initial 0-copy entries changed; clients wait for delivery.
      this.file.save({ ...this.file.all(), [botId]: next })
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
    // Replay uses the durable reservation if the receipt write fails.
    this.file.save(
      { ...this.file.all(), [botId]: confirmed.next },
      { notify: confirmed.replaced ? botId : undefined }
    )
  }

  /** Stamps a run started before its Home was kept; a stamped run keeps its own. */
  stampHome(botId: string, home: BotHomeOf): void {
    const current = this.get(botId)
    if (current && !current.home) {
      this.save({ ...current, home })
    }
  }

  onChange(listener: (run: GoogleSetupRun) => void): () => void {
    return this.file.onChange(listener)
  }

  /** Called after a deleted bot's run is dropped. */
  onForget(listener: (botId: string) => void): () => void {
    this.forgetListeners.add(listener)
    return () => this.forgetListeners.delete(listener)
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
    applyChange(next, actor, change, now)
    next.updatedAt = now
    next.revision = current.revision + 1
    return this.save(next)
  }

  private save(run: GoogleSetupRun): GoogleSetupRun {
    this.file.save(
      { ...this.file.all(), [run.botId]: run },
      { decision: run.botId, notify: run.botId }
    )
    return run
  }
}

function applyChange(
  run: GoogleSetupRun,
  actor: GoogleSetupActor,
  change: Exclude<GoogleSetupChange, { action: 'start' }>,
  now: number
): void {
  switch (change.action) {
    case 'step': {
      const finishes = change.status === 'done' || change.status === 'skipped'
      // Other steps the bot confirms by reading the page, in any path. A step it handed the person
      // stays theirs: no status change from the bot, so it can't reopen it to finish it.
      if (
        actor === 'bot' &&
        // Branding's policy box is the person's tick; once the bot reads it ticked it may finish
        // branding, so ticking is enough without Done.
        !(change.step === 'branding' && change.status === 'done') &&
        (run.steps[change.step]?.status === 'needs-user' ||
          (finishes && isPersonOwnedStep(run, change.step)))
      ) {
        throw new GoogleSetupOwnerCardError(PERSON_FINISHES)
      }
      const by =
        change.status === 'done' ? (botClicks(run, change.step) ? 'bot' : 'user') : undefined
      run.steps[change.step] = {
        status: change.status,
        at: now,
        ...(by ? { by } : {}),
        ...(change.note ? { note: change.note } : {})
      }
      if (change.step === 'client') {
        delete run.keyMissed
      }
      // "Let me do this one" ends with that step.
      if (change.status === 'done' && run.personStep === change.step) {
        delete run.personStep
      }
      return
    }
    case 'need-user':
      run.steps[change.step] = { status: 'needs-user', at: now, note: change.note }
      return
    case 'set': {
      // The page can move freely (say, after a restart closed it): nothing locks it.
      Object.assign(run, definedOnly(change))
      return
    }
    case 'answer':
      recordAnswer(run, actor, change.card, change.values, now)
      return
    case 'key-missed':
      run.keyMissed = { at: now, ...(change.reason ? { reason: change.reason } : {}) }
      return
    case 'finished-outside':
      if (actor === 'bot') {
        throw new GoogleSetupOwnerCardError(PERSON_FINISHES)
      }
      for (const step of change.steps) {
        const status = run.steps[step]?.status
        if (status !== 'done' && status !== 'skipped') {
          run.steps[step] = { status: 'done', at: now, note: GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE }
          if (run.personStep === step) {
            delete run.personStep
          }
        }
      }
      return
    case 'done':
      run.state = 'done'
      delete run.personStep
      return
    case 'fail':
      run.state = 'failed'
      run.lastError = change.error
      return
    case 'cancel':
      if (actor === 'bot') {
        throw new GoogleSetupError('Only your owner can stop the setup.')
      }
      run.state = 'cancelled'
  }
}

function definedOnly(change: Extract<GoogleSetupChange, { action: 'set' }>) {
  const { action: _action, ...fields } = change
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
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
