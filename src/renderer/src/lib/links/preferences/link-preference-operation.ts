import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { LinkPreferenceFields } from './link-preference-publication'
import { dismissLinkPreferenceNotice, showLinkPreferenceNotice } from './link-preference-notice'

export type LinkPreferenceSource = 'remember' | 'settings'
export type LinkAdmissionOutcome = 'admitted' | 'refused' | 'failed' | 'superseded'

/** One user choice, carried unchanged from selection through admission, write and notice. */
export type LinkPreferenceOperation = {
  readonly id: number
  readonly source: LinkPreferenceSource
  readonly requested: LinkPreferenceFields
  phase: 'selected' | 'issued' | 'settled' | 'ended'
}

/** A write's acknowledgement; replies and reads carry it so only that write's own fields count as an echo. */
export type LinkWriteAcknowledgement = (accepted: GlobalSettings) => void

export type LinkPreferenceWriter = {
  updateSettingsOrThrow: (
    updates: LinkPreferenceFields,
    onAcknowledged: LinkWriteAcknowledgement
  ) => Promise<void>
  /** One settings read applied on arrival; resolves to the window's link fields, or null when unreadable. */
  reconcile: (readFor: LinkWriteAcknowledgement) => Promise<LinkPreferenceFields | null>
}

let latestId = 0
const notIssued = new Set<LinkPreferenceOperation>()
/** Written but not yet settled, by acknowledgement: only a reply to that write can be its own echo. */
const inFlight = new Map<LinkWriteAcknowledgement, LinkPreferenceOperation>()
const choiceListeners = new Set<() => void>()
/** Any shown notice, so a newer choice dismisses it; only a Saved notice tracks the fields it announced. */
let visible: { opId: number; requested: LinkPreferenceFields | null } | null = null

const LINK_KEYS = [
  'openLinksInApp',
  'httpLinkClickBehavior',
  'openLinksInAppPreferencePrompted'
] as const

function matches(fields: LinkPreferenceFields, requested: LinkPreferenceFields): boolean {
  return LINK_KEYS.every((key) => !(key in requested) || fields[key] === requested[key])
}

function dismissVisible(): void {
  if (visible) {
    visible = null
    dismissLinkPreferenceNotice()
  }
}

function end(op: LinkPreferenceOperation): void {
  notIssued.delete(op)
  op.phase = 'ended'
}

// A function read, so the acknowledgement callback's phase change is not narrowed away.
function isSettled(op: LinkPreferenceOperation): boolean {
  return op.phase === 'settled'
}

function isCurrent(op: LinkPreferenceOperation): boolean {
  return op.id === latestId
}

export function onNewLinkPreferenceChoice(listener: () => void): () => void {
  choiceListeners.add(listener)
  return () => choiceListeners.delete(listener)
}

function notify(op: LinkPreferenceOperation, kind: 'saved' | 'failed' | 'unknown'): void {
  if (op.source !== 'remember' || !isCurrent(op)) {
    return
  }
  visible = { opId: op.id, requested: kind === 'saved' ? op.requested : null }
  try {
    showLinkPreferenceNotice(
      kind === 'saved' ? { kind, openLinksInApp: op.requested.openLinksInApp === true } : { kind }
    )
  } catch (error) {
    // A notice that fails to render must not read as a failed write or reach the opener.
    console.error('[links] preference notice failed:', error)
  }
}

/** The reply answers one of this window's in-flight writes, and every changed field is what that write gives. */
function isOwnEcho(
  patch: Readonly<Record<string, unknown>>,
  before: Partial<GlobalSettings> | null,
  replyTo: LinkWriteAcknowledgement | undefined
): boolean {
  const op = replyTo && inFlight.get(replyTo)
  if (!op) {
    return false
  }
  const requested: Readonly<Record<string, unknown>> = op.requested
  return LINK_KEYS.every(
    (key) => !(key in patch) || patch[key] === (key in requested ? requested[key] : before?.[key])
  )
}

/** A newer choice in this window supersedes every earlier one (E1). */
export function beginLinkPreferenceOperation(
  source: LinkPreferenceSource,
  requested: LinkPreferenceFields
): LinkPreferenceOperation {
  for (const earlier of notIssued) {
    end(earlier)
  }
  dismissVisible()
  const op: LinkPreferenceOperation = { id: ++latestId, source, requested, phase: 'selected' }
  notIssued.add(op)
  for (const listener of choiceListeners) {
    listener()
  }
  return op
}

/** Another window or main accepted a different link choice; a choice not yet written yields to it (E2). */
export function noteIncomingLinkPatch(
  patch: Readonly<Record<string, unknown>>,
  before: Partial<GlobalSettings> | null,
  replyTo?: LinkWriteAcknowledgement
): void {
  // Any link field counts: re-picking Ask in another window changes only the prompted flag on upgraded profiles.
  const changed = LINK_KEYS.some((key) => key in patch && patch[key] !== before?.[key])
  // The origin window gets no broadcast of its own write, so only that write's reply can carry its older echo.
  if (!changed || isOwnEcho(patch, before, replyTo)) {
    return
  }
  for (const op of notIssued) {
    end(op)
  }
  for (const listener of choiceListeners) {
    listener()
  }
}

/** Link fields moved away from what a visible notice announced (E3). */
export function noteLinkFieldsArrived(current: LinkPreferenceFields): void {
  if (visible?.requested && !matches(current, visible.requested)) {
    dismissVisible()
  }
}

/** Remember writes only after the open was admitted, and only while it is still the newest choice (E4). */
export function admitLinkPreferenceOperation(
  op: LinkPreferenceOperation,
  outcome: LinkAdmissionOutcome
): boolean {
  if (op.phase !== 'selected') {
    return false
  }
  if (outcome !== 'admitted' || !isCurrent(op)) {
    end(op)
    return false
  }
  return true
}

/** Never rejects: an unreadable outcome becomes the unknown notice, not an error the opener sees. */
export async function writeLinkPreference(
  op: LinkPreferenceOperation,
  writer: LinkPreferenceWriter
): Promise<void> {
  if (op.phase !== 'selected') {
    return
  }
  notIssued.delete(op)
  op.phase = 'issued'
  const acknowledge: LinkWriteAcknowledgement = (accepted) => {
    op.phase = 'settled'
    // Main replies after the committed write; a later accepted change in it means the choice did not stick.
    if (matches(accepted, op.requested)) {
      notify(op, 'saved')
    }
  }
  inFlight.set(acknowledge, op)
  try {
    try {
      await writer.updateSettingsOrThrow(op.requested, acknowledge)
      return
    } catch {
      // Work after an acknowledged reply can still throw; the write itself already settled.
      if (isSettled(op)) {
        return
      }
      // A rejected reply does not prove main refused the write; one committed read decides.
    }
    let reconciled: LinkPreferenceFields | null
    try {
      reconciled = await writer.reconcile(acknowledge)
    } catch {
      reconciled = null
    }
    op.phase = 'settled'
    if (reconciled === null) {
      notify(op, 'unknown')
    } else if (matches(reconciled, op.requested)) {
      notify(op, 'saved')
    } else {
      notify(op, 'failed')
    }
  } finally {
    inFlight.delete(acknowledge)
  }
}
