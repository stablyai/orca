// What a Google setup's one card shows now, from the run. The host's rows only say what was asked when.
import type { GoogleSetupBlocker } from '../../../../../../src/shared/google/google-setup-blocker'
import type { GoogleSetupCardRef } from '../../../../../../src/shared/google/google-setup-card'
import {
  googleSetupAnsweredServices,
  googleSetupBlockerIsConnect,
  googleSetupChoiceChangeable,
  googleSetupConnectOpen,
  googleSetupProgressView
} from '../../../../../../src/shared/google/google-setup-card-view'
import { googleSetupWaitingCard } from '../../../../../../src/shared/google/google-setup-waiting-card'
import {
  googleSetupRunActive,
  type GoogleSetupRun,
  type GoogleSetupStep,
  type GoogleSetupStepStatus
} from '../../../../../../src/shared/google/google-setup-run'
import type { MobileBotCardStepState } from './MobileBotCardParts'

/** A choice the owner opened again. */
export type MobileGoogleSetupChanging = 'account' | 'services'

export type MobileGoogleSetupFace =
  | { kind: 'path' | 'account' | 'services' | 'progress' | 'connected' | 'stopped' }
  /** `blocker`: what the sign-in after it also needs, which can be put right meanwhile. */
  | { kind: 'step'; step: GoogleSetupStep; blocker: GoogleSetupBlocker | null }
  /** The work stopped on something; `blocker` says what gets it going. */
  | { kind: 'stuck'; blocker: GoogleSetupBlocker }
  | { kind: 'connect'; blocker: GoogleSetupBlocker | null }

export function mobileGoogleSetupFace(
  run: GoogleSetupRun,
  blocker: GoogleSetupBlocker | null,
  card: GoogleSetupCardRef,
  changing: MobileGoogleSetupChanging | null
): MobileGoogleSetupFace {
  if (card.card === 'connected') {
    return { kind: 'connected' }
  }
  const { panel } = googleSetupProgressView(run, blocker, true)
  if (panel) {
    return { kind: 'stuck', blocker: panel }
  }
  // From the run, not the newest row: a step can wait again after a later row was written.
  const waiting = googleSetupWaitingCard(run)
  const signInBlocker = blocker && googleSetupBlockerIsConnect(blocker) ? blocker : null
  if (
    // A step that waits comes before the sign-in, even under a sign-in row.
    (waiting ?? card).card === 'connect' &&
    (signInBlocker || googleSetupConnectOpen(run))
  ) {
    return { kind: 'connect', blocker: signInBlocker }
  }
  if (!googleSetupRunActive(run)) {
    return { kind: run.state === 'done' ? 'connected' : 'stopped' }
  }
  // Opened before the bot started in Google Cloud, a choice closes once it has.
  if (changing && googleSetupChoiceChangeable(run)) {
    return { kind: changing }
  }
  if (waiting?.card === 'path' || (card.card === 'path' && !run.answers.path)) {
    return { kind: 'path' }
  }
  if (waiting?.card === 'account') {
    return { kind: 'account' }
  }
  if (waiting?.card === 'step' && waiting.step) {
    return { kind: 'step', step: waiting.step, blocker: signInBlocker }
  }
  if (
    waiting?.card === 'services' ||
    (card.card === 'services' && googleSetupAnsweredServices(run) === null)
  ) {
    return { kind: 'services' }
  }
  return { kind: 'progress' }
}

export const isGoogleSetupStepDone = (status: GoogleSetupStepStatus): boolean =>
  status === 'done' || status === 'skipped'

/** `stuck`: the setup waits on something, so its step isn't running. */
export function mobileGoogleSetupStepState(
  status: GoogleSetupStepStatus,
  stuck: boolean
): MobileBotCardStepState {
  return status === 'done' || status === 'failed'
    ? status
    : status === 'pending' || status === 'skipped'
      ? 'todo'
      : stuck
        ? 'stopped'
        : 'current'
}
