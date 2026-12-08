/**
 * Who gets the heads-up that a future update removes the old `\\wsl.localhost` bridge, and which
 * next step it offers. Pure: decided from state the window already holds.
 */
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorAnswerOf } from '../../../../shared/wsl-move/wsl-move-orchestrator-answer'
import {
  wslBridgeDistros,
  wslBridgeProjectCount,
  type WslBridgeMovePrompt,
  type WslBridgeMovePromptInput
} from './wsl-bridge-move-prompt-eligibility'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'

/** `wsl1`: convert the distro first; `switch-off`: turn WSL hosts on; `declined`: Move…. */
export type WslBridgeRemovalCohort = 'wsl1' | 'switch-off' | 'declined'

export type WslBridgeRemovalNotice = {
  distro: string
  /** The key its dismissal is saved under. */
  key: string
  projects: number
  cohort: WslBridgeRemovalCohort
}

/** What the window last read from the WSL registry; null until a read succeeds. */
export type WslBridgeDistroRegistry = {
  /** Keys (see `wslMoveOrchestratorDistroKey`) of every registered distro. */
  registered: ReadonlySet<string>
  /** Keys of the distros the registry reports as WSL 1. */
  wsl1: ReadonlySet<string>
} | null

export type WslBridgeRemovalNoticeInput = Pick<
  WslBridgeMovePromptInput,
  'repos' | 'folders' | 'settings' | 'records' | 'recordsLoaded'
> & {
  /** The user's WSL hosts switch. */
  settingOn: boolean
  /** The switch on and not serve-only, so Move… can run. */
  acceptsNewWork: boolean
  registry: WslBridgeDistroRegistry
  /** Saved dismissals (`wslBridgeRemovalNoticeKey`). */
  dismissed: readonly string[]
}

/** Per cohort, so dismissing one card doesn't mute a different next step later. */
export function wslBridgeRemovalNoticeKey(
  distroKey: string,
  cohort: WslBridgeRemovalCohort
): string {
  return `distro:${distroKey}:${cohort}`
}

/** States no move prompt will ask about again: every decline (also one a Restore left pending), and a host Remove left pending. */
function parkedBeyondPrompt(record: WslMoveOrchestratorRecord | undefined): boolean {
  const state = record?.state
  if (!record || !state) {
    return false
  }
  // No automatic trigger starts an answered distro, so backoff and done stay put; a running move
  // (moving, deferred, waiting-for-host) and the R38 states keep their own host-row copy.
  const settled = ['idle', 'pending', 'parked', 'backoff', 'done'].includes(state.kind)
  if (settled && wslMoveOrchestratorAnswerOf(record)?.choice === 'not-asked') {
    return true
  }
  return (
    state.kind === 'parked' && (state.reason === 'declined' || state.reason === 'removal-pending')
  )
}

function cohortFor(input: WslBridgeRemovalNoticeInput, key: string): WslBridgeRemovalCohort | null {
  // WSL 1 can't be a host whatever the switch says, so converting comes first.
  if (input.registry?.wsl1.has(key)) {
    return 'wsl1'
  }
  if (!input.settingOn) {
    return 'switch-off'
  }
  // Serve-only can't move anything yet, so there is no next step to offer.
  if (input.acceptsNewWork && input.recordsLoaded && parkedBeyondPrompt(input.records[key])) {
    return 'declined'
  }
  return null
}

/** One notice per distro whose bridge projects the removal would strand, until dismissed. */
export function wslBridgeRemovalNotices(
  input: WslBridgeRemovalNoticeInput
): WslBridgeRemovalNotice[] {
  const dismissed = new Set(input.dismissed)
  const notices: WslBridgeRemovalNotice[] = []
  for (const [distroKey, distro] of wslBridgeDistros(input)) {
    // An unregistered distro can't become a host, so Turn on or Move… would only fail.
    if (input.registry && !input.registry.registered.has(distroKey)) {
      continue
    }
    const cohort = cohortFor(input, distroKey)
    if (!cohort) {
      continue
    }
    const key = wslBridgeRemovalNoticeKey(distroKey, cohort)
    const projects = dismissed.has(key) ? 0 : wslBridgeProjectCount(input, distro)
    if (projects > 0) {
      notices.push({ distro, key, projects, cohort })
    }
  }
  return notices
}

/** Adds a dismissal once; the saved list only grows by the user's clicks. */
export function withWslBridgeRemovalDismissal(
  dismissed: readonly string[] | undefined,
  key: string
): string[] {
  const current = dismissed ?? []
  return current.includes(key) ? [...current] : [...current, key]
}

export type WslBridgeCard =
  | { kind: 'prompt'; prompt: WslBridgeMovePrompt }
  | { kind: 'notice'; notice: WslBridgeRemovalNotice }

/** At most one bridge card in the sidebar: a move prompt first, then a removal notice. */
export function wslBridgeCardToShow(
  prompts: readonly WslBridgeMovePrompt[],
  notices: readonly WslBridgeRemovalNotice[]
): WslBridgeCard | null {
  if (prompts[0]) {
    return { kind: 'prompt', prompt: prompts[0] }
  }
  return notices[0] ? { kind: 'notice', notice: notices[0] } : null
}

/** Only a shown WSL 1 card waits on a conversion done outside Orca; nothing else re-reads on focus. */
export function wslBridgeCardRereadsOnFocus(card: WslBridgeCard | null): boolean {
  return card?.kind === 'notice' && card.notice.cohort === 'wsl1'
}

/**
 * The registry after a `listDistros` read (null: the read failed). Main answers [] when the
 * registry can't be read, so a failed or empty read keeps the last good answer, and stays unknown
 * (null, filtering nothing as gone) only until a first good read.
 */
export function nextWslBridgeDistroRegistry(
  previous: WslBridgeDistroRegistry,
  distros: readonly { name: string; version: 1 | 2 | null }[] | null
): WslBridgeDistroRegistry {
  if (!distros || distros.length === 0) {
    return previous
  }
  const key = (name: string): string => wslMoveOrchestratorDistroKey(name)
  return {
    registered: new Set(distros.map((distro) => key(distro.name))),
    wsl1: new Set(distros.filter((distro) => distro.version === 1).map((d) => key(d.name)))
  }
}

/** Where the bridge cards may mount: Windows with WSL hosts, and their server files shipped. */
export function wslBridgeCardsMount(args: {
  hostsAvailable: boolean
  serverFilesMissing: boolean
}): boolean {
  // Without the server files there is no host to move to, so no next step to offer.
  return args.hostsAvailable && !args.serverFilesMissing
}
