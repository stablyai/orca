// The linked Folder Projects section a running bot chat should replace when its links change.
import { botTurnFingerprint as fingerprint } from '../soul-memory/bot-turn-memory-update'

export type BotTurnProjectContextProvider = {
  /** A key that moves when the bot's linked project references change. */
  key: (botId: string) => string | null
  /** The current Linked Folder Projects instructions section, or null for none. */
  section: (botId: string) => Promise<string | null>
}

export type BotTurnProjectContextState = {
  key: string
  section: string | null
  /** The section the agent holds (fingerprint); null: unknown. */
  held: string | null
  /** The section the launch prompt gave, kept across compaction. */
  launched: string | null
}

export function launchedBotProjectContext(
  key: string,
  section: string | null,
  delivered: boolean
): BotTurnProjectContextState {
  const held = delivered ? fingerprint(section) : null
  return { key, section, held, launched: held }
}

export async function relinkedBotProjectContext(
  provider: BotTurnProjectContextProvider | undefined,
  botId: string,
  state: BotTurnProjectContextState | undefined
): Promise<BotTurnProjectContextState | null> {
  if (!provider || !state) {
    return null
  }
  const key = provider.key(botId)
  if (key === null || key === state.key) {
    return null
  }
  const section = await provider.section(botId).catch(() => undefined)
  return section === undefined ? null : { ...state, key, section }
}

export function botProjectContextUpdate(
  state: BotTurnProjectContextState | undefined
): { text: string; held: string } | null {
  if (!state) {
    return null
  }
  const held = fingerprint(state.section)
  if (held === state.held) {
    return null
  }
  return {
    held,
    text: state.section
      ? `[Orca: the Linked Folder Projects for this bot are now as follows. This replaces any earlier Linked Folder Projects list or project instructions.]\n\n${state.section}`
      : '[Orca: this bot has no linked Folder Projects now; any earlier Linked Folder Projects list or project instructions no longer apply.]'
  }
}

export function botProjectContextAfterCompaction(
  state: BotTurnProjectContextState
): BotTurnProjectContextState {
  return { ...state, held: state.launched }
}

export type BotTurnProjectContextLaunch = {
  key: string
  section: string | null
  delivered: boolean
}

/** A worker launch keeps what the agent held across a resume whose instructions it does not rebuild. */
export function workerBotProjectContext(
  launch: BotTurnProjectContextLaunch,
  prior: BotTurnProjectContextState | undefined
): BotTurnProjectContextState {
  if (launch.delivered) {
    return launchedBotProjectContext(launch.key, launch.section, true)
  }
  if (prior) {
    return { ...prior, key: launch.key, section: launch.section }
  }
  return launchedBotProjectContext(launch.key, launch.section, false)
}
