import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import {
  botClicks,
  GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE,
  GoogleSetupError,
  GoogleSetupOwnerCardError,
  isPersonOwnedStep,
  PERSON_FINISHES,
  recordAnswer,
  type GoogleSetupActor
} from './google-setup-rules'
import type { GoogleSetupChange } from './google-setup-runs'

export function applyGoogleSetupChange(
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
