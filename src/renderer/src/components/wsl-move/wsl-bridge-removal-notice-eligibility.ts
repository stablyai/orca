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

/** The prompts the registry allows: WSL 1 can't be a host, and an unregistered distro is gone. */
export function wslBridgeMovePromptsInRegistry(
  prompts: readonly WslBridgeMovePrompt[],
  registry: WslBridgeDistroRegistry
): readonly WslBridgeMovePrompt[] {
  if (!registry) {
    return prompts
  }
  return prompts.filter(({ distro }) => {
    const key = wslMoveOrchestratorDistroKey(distro)
    // Move… would only fail on either.
    return registry.registered.has(key) && !registry.wsl1.has(key)
  })
}

/**
 * Focus re-reads the registry only while a card could show: one is a candidate now, or one the
 * registry alone hides (an unregistered or WSL 1 distro) would come back after a re-register.
 */
export function wslBridgeCardsRereadOnFocus(args: {
  /** Prompts before the registry's say. */
  unfilteredPrompts: readonly unknown[]
  /** Notices with the registry unknown, so none hides as gone. */
  unknownRegistryNotices: readonly unknown[]
  notices: readonly unknown[]
}): boolean {
  return (
    args.unfilteredPrompts.length > 0 ||
    args.unknownRegistryNotices.length > 0 ||
    args.notices.length > 0
  )
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

/**
 * The registry after a read of main's registered distros (null: unreadable or failed). An empty
 * list is treated as unknown too, never "every distro gone"; a failed or empty read keeps the last
 * good answer, and stays unknown (null, filtering nothing as gone) only until a first good read.
 */
export function nextWslBridgeDistroRegistry(
  previous: WslBridgeDistroRegistry,
  distros: readonly { name: string; version: 1 | 2 | null }[] | null
): WslBridgeDistroRegistry {
  if (!distros || distros.length === 0) {
    return previous
  }
  const key = (name: string): string => wslMoveOrchestratorDistroKey(name)
  const registered = new Set(distros.map((distro) => key(distro.name)))
  const wsl1 = new Set(distros.filter((distro) => distro.version === 1).map((d) => key(d.name)))
  // An unchanged answer keeps its identity, so a focus re-read doesn't re-run the cards' memos.
  if (previous && sameKeys(previous.registered, registered) && sameKeys(previous.wsl1, wsl1)) {
    return previous
  }
  return { registered, wsl1 }
}

/** Where the bridge cards may mount: Windows with WSL hosts, and their server files shipped. */
export function wslBridgeCardsMount(args: {
  hostsAvailable: boolean
  serverFilesMissing: boolean
}): boolean {
  // Without the server files there is no host to move to, so no next step to offer.
  return args.hostsAvailable && !args.serverFilesMissing
}
