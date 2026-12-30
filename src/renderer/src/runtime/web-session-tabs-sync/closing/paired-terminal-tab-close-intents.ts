import {
  MAX_PAIRED_TERMINAL_TAB_CLOSE_INTENTS,
  PAIRED_TERMINAL_TAB_CLOSE_INTENT_MAX_AGE_MS,
  pairedTerminalTabCloseIntentKey,
  type PairedTerminalTabCloseIntent
} from '../../../../../shared/workspace-layout/terminal-surfaces/paired-terminal-tab-close-intent'
import {
  appendEnvironmentCloseIntents,
  removeEnvironmentCloseIntents,
  type EnvironmentCloseIntentList
} from '../close-intents/environment-close-intent-list'
import { isRelayedThroughAny } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

export type PairedTerminalTabCloseIntentsByEnvironment = Record<
  string,
  PairedTerminalTabCloseIntent[]
>

const PAIRED_TERMINAL_TAB_CLOSE_INTENT_LIST: EnvironmentCloseIntentList<PairedTerminalTabCloseIntent> =
  {
    keyOf: pairedTerminalTabCloseIntentKey,
    maxPerEnvironment: MAX_PAIRED_TERMINAL_TAB_CLOSE_INTENTS,
    maxAgeMs: PAIRED_TERMINAL_TAB_CLOSE_INTENT_MAX_AGE_MS
  }

/** Adds a held close, newest last, bounded per environment. Returns null if unchanged. */
export function recordPairedTerminalTabCloseIntent(
  current: PairedTerminalTabCloseIntentsByEnvironment,
  environmentId: string,
  intent: PairedTerminalTabCloseIntent
): PairedTerminalTabCloseIntentsByEnvironment | null {
  return appendEnvironmentCloseIntents(PAIRED_TERMINAL_TAB_CLOSE_INTENT_LIST, current, [
    { environmentId, intent }
  ])
}

/** Drops the named intents plus anything past the give-up bound. Returns null if unchanged. */
export function clearPairedTerminalTabCloseIntents(
  current: PairedTerminalTabCloseIntentsByEnvironment,
  args: { environmentId: string; intentKeys: readonly string[]; now: number }
): PairedTerminalTabCloseIntentsByEnvironment | null {
  return removeEnvironmentCloseIntents(PAIRED_TERMINAL_TAB_CLOSE_INTENT_LIST, current, {
    environmentId: args.environmentId,
    keys: args.intentKeys,
    now: args.now
  })
}

/** A relayed WSL host is listed by its paired computer, not in the catalog, so it counts with it. */
export function isCloseHostAmong(environmentId: string, hosts: ReadonlySet<string>): boolean {
  return hosts.has(environmentId) || isRelayedThroughAny(environmentId, hosts)
}

/** Only the closes owed to a host still known (`knownRuntimeHostIds`); the rest can never be sent.
 *  Unknown (null) keeps them all. */
export function retainPairedTerminalTabCloseIntentsForCatalog(
  intents: PairedTerminalTabCloseIntentsByEnvironment,
  known: ReadonlySet<string> | null
): PairedTerminalTabCloseIntentsByEnvironment {
  if (!known) {
    return intents
  }
  return Object.fromEntries(Object.entries(intents).filter(([id]) => isCloseHostAmong(id, known)))
}
