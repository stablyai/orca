// Each bot's Google setup run on this computer, saved beside this runtime's data so it survives a
// restart. The bot moves it with `orca bot google-setup`; the owner's card answers change its path.
// Nothing a bot sends can hand itself the clicks back: only an owner answer leaves Guide me here.
import type { BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  googleSetupAwaitsKey,
  googleSetupKeyMissed,
  type GoogleSetupCard,
  type GoogleSetupRunMode,
  type GoogleSetupRun,
  type GoogleSetupStep,
  type GoogleSetupStepStatus
} from '#shared/google/google-setup-run'
import type { GoogleServiceChoice } from '#shared/google/google-scopes'
import { registerGoogleSetupRunsSettle } from '../shutdown-hooks/core-shutdown-hooks'
import { announceGoogleSetupRunChanged } from './google-setup-change-events'
import { reserveGoogleSetupCards, confirmGoogleSetupCards } from './google-setup-card-delivery'
import type { GoogleSetupCardRef } from '#shared/google/google-setup-card'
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
    () => readFileSync(this.path(), 'utf-8'),
    (run) => this.listeners.forEach((listener) => listener(run)),
    () => this.now()
  )
  private readonly listeners = new Set<(run: GoogleSetupRun) => void>()
  private readonly forgetListeners = new Set<(botId: string) => void>()

  constructor(
    private readonly path: () => string = () =>
      join(dirname(getDataFile()), 'orca-google-setup-runs.json'),
    private readonly now: () => number = () => Date.now()
  ) {}

  readonly isLoaded = this.file.isLoaded.bind(this.file)
  readonly unsupportedPages = this.file.unsupportedPages
  readonly load = this.file.load.bind(this.file)
  readonly tryLoad = this.file.tryLoad.bind(this.file)
  readonly list = this.file.list.bind(this.file)
  readonly listActive = this.file.listActive.bind(this.file)
  readonly requireSaved = this.file.requireSaved.bind(this.file)
  readonly trackDelivery = this.file.trackDelivery.bind(this.file)
  readonly settled = this.file.settled.bind(this.file)

  async forget(botId: string): Promise<void> {
    try {
      await this.file.forget(botId)
    } finally {
      this.forgetListeners.forEach((listener) => listener(botId))
    }
  }

  get(botId: string, view?: 'saved'): GoogleSetupRun | null {
    const current = this.file.all()[botId]
    return (view && current ? this.file.all(view)[botId] : current) ?? null
  }

  async withSavedKeyRun<T>(botId: string, action: (run: GoogleSetupRun | null) => T): Promise<T> {
    // Another decision can start while a write lands. Recheck without yielding before import.
    do {
      await this.load(botId).catch(() => undefined)
    } while (this.file.hasDecision(botId))
    const run = this.get(botId, 'saved')
    return action(run && googleSetupAwaitsKey(run) ? run : null)
  }

  stampCards(botId: string, chat: string, refs: GoogleSetupCardRef[]): GoogleSetupCardRef[] {
    const run = this.get(botId)
    if (!run || refs.some((ref) => ref.runId !== run.id)) {
      return []
    }
    const { next, cards } = reserveGoogleSetupCards(run, chat, refs)
    if (next !== run) {
      this.file.save({ ...this.file.all(), [botId]: next })
    }
    return cards
  }

  rememberCardChats(refs: readonly GoogleSetupCardRef[], chat: string): void {
    const botId = refs[0]?.botId
    const run = botId && this.get(botId)
    if (!run) {
      return
    }
    const next = confirmGoogleSetupCards(run, chat, refs)
    if (next) {
      const notify = next.revision !== run.revision ? botId : undefined
      this.file.save({ ...this.file.all(), [botId]: next }, { notify })
    }
  }

  /** Stamps a run started before its Home was kept; a stamped run keeps its own. */
  stampHome(botId: string, home: BotHomeOf): void {
    const current = this.get(botId)
    if (current && !current.home) {
      this.save({ ...current, home })
    }
  }

  /** Announces changes as saved. Optional replay includes initial runs, or delivers only those. */
  onChange(listener: (run: GoogleSetupRun) => void, replay?: 'on-load' | 'load-only'): () => void {
    if (replay !== 'load-only') {
      this.listeners.add(listener)
    }
    if (replay && !this.file.isLoaded()) {
      this.file.initialListeners.set(listener, replay)
    }
    return () => {
      this.file.initialListeners.delete(listener)
      this.listeners.delete(listener)
    }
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
    const { botId } = run
    this.file.save({ ...this.file.all(), [botId]: run }, { decision: botId, notify: botId })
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
      run.keyMissed = googleSetupKeyMissed(now, change.reason)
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
  if (!installed) {
    installed = new GoogleSetupRuns()
    installed.onChange((run) => announceGoogleSetupRunChanged(run.botId))
  }
  return installed
}

/** Flushes any queued Google setup runs write during shutdown without initializing the store. */
export function settleGoogleSetupRuns(): Promise<void> {
  return installed ? installed.settled() : Promise.resolve()
}

registerGoogleSetupRunsSettle(settleGoogleSetupRuns)
