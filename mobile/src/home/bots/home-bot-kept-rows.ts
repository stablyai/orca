import type { BotGroup } from '../../../../src/shared/bots/groups/bot-group-schema'
import type { BotComputerAnswer } from '../../bots/links/bot-link-host-reads'
import { botsOfflineWord } from '../../bots/host-bot-listing'
import { mobileBotGroupFaces } from '../../bots/host-bot-row-facts'
import type { Translate } from '../../i18n/mobile-i18n'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import type { HomeBotRow, Place } from './home-bot-row-views'
import {
  keptComputerEntries,
  placeholderComputerEntry,
  type HomeComputerEntry
} from './home-computer-record'

export function keptEntriesWithStatus(
  kept: Parameters<typeof keptComputerEntries>[0],
  offline: boolean,
  notConnected: boolean,
  installationId?: string
): HomeComputerEntry[] {
  const mode = offline || notConnected ? 'offline' : 'pending'
  return keptComputerEntries(kept, mode, installationId).map((entry) =>
    notConnected ? { ...entry, notConnected: true as const } : entry
  )
}

export function settledPlaceholderEntry(
  hostId: string,
  offline: boolean,
  notConnected: boolean,
  hydrated: boolean,
  installationId?: string
): HomeComputerEntry {
  const settled = (offline || notConnected) && hydrated
  const entry = placeholderComputerEntry(hostId, settled ? 'offline' : 'pending', installationId)
  return settled && notConnected ? { ...entry, notConnected: true as const } : entry
}

/** A computer's kept bots and rooms: no dot, no line and no Needs you; offline or not connected,
 *  with how long ago each was last active. */
export function keptRows(
  place: Place,
  answer: Extract<BotComputerAnswer['answer'], { kind: 'bots' }>,
  mode: 'pending' | 'offline' | 'not-connected',
  groups: readonly BotGroup[],
  lastActivity: Readonly<Record<string, number>>,
  now: number,
  t: Translate
): HomeBotRow[] {
  const offline = mode === 'offline'
  const notConnected = mode === 'not-connected'
  const kept = (key: string, title: string) => {
    const at = lastActivity[key] ?? 0
    return {
      key,
      placeKey: place.placeKey,
      computerKey: place.computerKey,
      pairedHostId: place.pairedHostId,
      executionHost: place.executionHost,
      hostLabel: place.hostLabel,
      title,
      // The row adds its computer's name, so the line says why its picture is dimmed or inactive.
      preview: notConnected
        ? t('hostScreen.hostScreenHeader.notConnected', 'Not connected')
        : offline
          ? botsOfflineWord(t)
          : '',
      age: (offline || notConnected) && at > 0 ? formatTimeAgo(at, now, t) : null,
      unread: false,
      needsYou: 0,
      activityAt: at,
      ...(offline
        ? { offline: true as const }
        : notConnected
          ? { notConnected: true as const }
          : {})
    }
  }
  const bots = answer.bots
  return [
    ...bots.map((bot): HomeBotRow => ({
      ...kept(`${place.placeKey}\nbot:${bot.id}`, bot.name),
      kind: 'bot',
      bot,
      dot: null,
      line: null,
      asking: false
    })),
    ...groups.map((group): HomeBotRow => ({
      ...kept(`${place.placeKey}\ngroup:${group.id}`, group.name),
      kind: 'group',
      group,
      faces: mobileBotGroupFaces(group, bots, place.computerKey),
      dot: null
    }))
  ]
}

export type HomeSideChatBotRow = Extract<HomeBotRow, { kind: 'bot' }>

/** Bots a side chat can start with from Home: on a reachable computer, in Home's order (needs you, then latest activity). */
export function homeSideChatBots(rows: readonly HomeBotRow[]): HomeSideChatBotRow[] {
  return rows.filter(
    (row): row is HomeSideChatBotRow => row.kind === 'bot' && !row.offline && !row.notConnected
  )
}
