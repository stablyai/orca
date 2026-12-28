import { hostBotsKey, pairedHostIdOfBotsKey } from '../../bots/core/host-bots-read'
import type { Translate } from '../../i18n/mobile-i18n'
import type { HomeBots, HomeBotsUnavailable } from './home-bot-rows'

type HomeBotsNotice =
  | { kind: 'waiting' }
  | { kind: 'unavailable' }
  | { kind: 'first' }
  | { kind: 'failed'; failures: HomeBotsUnavailable[] }
  | { kind: 'offline'; entry: HomeBotsUnavailable }
  | { kind: 'empty'; title: string; message: string }
  /** Every computer is too old to list bots: the update notice for each. */
  | { kind: 'update'; entries: readonly HomeBotsUnavailable[] }
  | {
      kind: 'lines'
      failures: HomeBotsUnavailable[]
      lines: { key: string; text: string }[]
      /** Computers too old to list bots, each shown as the update notice under the rows. */
      updates: readonly HomeBotsUnavailable[]
    }

/** What the tab says beside its rows: a wait for a first answer, one empty state when every computer
 *  is too old or switched off, else a quiet line per computer it can't list. */
export function homeBotsNotice(
  bots: HomeBots,
  t: Translate,
  /** Shares offered to this account list above the rows, so the list isn't empty. */
  requests: boolean,
  canCreate: boolean,
  onDemandHosts: ReadonlyMap<string, string>
): HomeBotsNotice {
  const empty = bots.rows.length === 0 && !requests
  if (empty && bots.awaiting) {
    return { kind: 'waiting' }
  }
  // One paired desktop can also be the route to several saved servers.
  const reasons = onDemandHosts.size
    ? distinct(
        bots.unavailable.map((entry) => {
          const host = pairedHostIdOfBotsKey(entry.key)
          if (entry.reason !== 'unreachable' || host === undefined) {
            return entry
          }
          const label = onDemandHosts.get(host)
          return label === undefined ? entry : { key: host, label, reason: entry.reason }
        })
      )
    : bots.unavailable
  if (empty && reasons.length === 0) {
    if (bots.computers.some((entry) => entry.mode === 'pending')) {
      return { kind: 'waiting' }
    }
    if (canCreate) {
      return { kind: 'first' }
    }
    // A kept empty list can outlive the connection. It can't take a new bot.
    const computers = bots.computers.flatMap((entry): HomeBotsUnavailable[] => {
      if (entry.answer.kind !== 'bots' || !entry.answer.enabled) {
        return []
      }
      // A server can accept new bots even when its paired desktop is too old to relay creation.
      if (entry.mode === 'live' && entry.answer.takesCreate) {
        return []
      }
      return [
        {
          key: entry.key,
          label: bots.labels.get(entry.key) ?? '',
          reason: entry.mode === 'offline' ? 'unreachable' : 'update',
          ...(entry.serverLabel
            ? { desktopLabel: bots.labels.get(hostBotsKey(entry.pairedHostId)) }
            : {})
        }
      ]
    })
    const updates = computers.filter((entry) => entry.reason === 'update')
    if (updates.length > 0) {
      return { kind: 'update', entries: updates }
    }
    if (computers.length === 1) {
      return { kind: 'offline', entry: computers[0] }
    }
    return { kind: 'unavailable' }
  }
  const only = reasons[0]?.reason
  if (empty && only === 'unreachable' && reasons.length === 1) {
    return { kind: 'offline', entry: reasons[0] }
  }
  if (
    empty &&
    !bots.listable &&
    (only === 'update' || only === 'off') &&
    reasons.every((entry) => entry.reason === only)
  ) {
    return only === 'update'
      ? { kind: 'update', entries: distinct(reasons) }
      : offNotice(reasons, t)
  }
  const failures = reasons.filter(({ reason }) => reason === 'failed' || reason === 'discovery')
  if (empty && failures.length === reasons.length) {
    return { kind: 'failed', failures }
  }
  const quiet = reasons.filter(
    (entry): entry is QuietReason => entry.reason === 'off' || entry.reason === 'unreachable'
  )
  // Several out of reach say so once: Feed lists which.
  const isAway = (entry: QuietReason) =>
    entry.reason === 'unreachable' && !onDemandHosts.has(entry.key)
  const away = distinct(quiet.filter(isAway))
  const onDemand = (entry: QuietReason) =>
    entry.reason === 'unreachable' && onDemandHosts.has(entry.key)
  const groupOnDemand = onDemandHosts.size > 1 && quiet.filter(onDemand).length > 1
  const lines = quiet
    .filter((entry) => (away.length < 2 || !isAway(entry)) && (!groupOnDemand || !onDemand(entry)))
    .map((entry) => ({
      key: `${entry.reason}:${entry.key}`,
      text: endLine(entry, t, onDemandHosts.get(entry.key))
    }))
  if (groupOnDemand) {
    lines.push({
      key: 'on-demand',
      text: t('home.bots.checkComputers', 'Check your computer connections in Feed.')
    })
  }
  if (away.length > 1) {
    lines.push({
      key: 'unreachable',
      text: t(
        'home.bots.cantReachMany',
        'Can’t reach {{count}} computers. Their bots show when they’re back.',
        { count: away.length }
      )
    })
  }
  const updates = distinct(reasons.filter((entry) => entry.reason === 'update'))
  const off = quiet.filter((entry) => entry.reason === 'off')
  if (
    empty &&
    off.length > 0 &&
    quiet.some((entry) => entry.reason === 'unreachable') &&
    quiet.length === reasons.length &&
    reachableComputersOff(bots.computers)
  ) {
    const notice = offNotice(off, t)
    const awayLines = lines.filter(
      ({ key }) => key.startsWith('unreachable') || key === 'on-demand'
    )
    return {
      ...notice,
      message: [notice.message, ...awayLines.map(({ text }) => text)].join('\n\n')
    }
  }
  return { kind: 'lines', lines, failures, updates }
}

// Kept answers can say both on and off. A mixed notice needs a live computer with bots off.
function reachableComputersOff(computers: HomeBots['computers']): boolean {
  let liveOff = false
  for (const { mode, answer } of computers) {
    if (mode === 'offline' || answer.kind !== 'bots') {
      continue
    }
    if (answer.enabled) {
      return false
    }
    liveOff ||= mode === 'live'
  }
  return liveOff
}

// Two computers that share a name are still two; one computer listed twice is one.
function distinct(entries: readonly HomeBotsUnavailable[]): HomeBotsUnavailable[] {
  const seen = new Set<string>()
  return entries.filter((entry) => !seen.has(entry.key) && Boolean(seen.add(entry.key)))
}

type QuietReason = HomeBotsUnavailable & { reason: 'off' | 'unreachable' }

export function offlineBotMessage(
  t: Translate,
  host: string,
  openInFeed: string | undefined
): string {
  return openInFeed !== undefined
    ? t('bots.list.openInFeed', 'Open {{host}} in Feed to connect.', { host: openInFeed })
    : t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', { host })
}

function endLine(entry: QuietReason, t: Translate, openInFeed: string | undefined): string {
  const host = entry.label
  switch (entry.reason) {
    case 'off':
      return t('bots.list.offEnd', 'Bots are off on {{host}}.', { host })
    case 'unreachable':
      return offlineBotMessage(t, host, openInFeed)
  }
}

/** The paired computer, with its Update; a server is named and its computer updates it. */
export function homeBotsUpdateTarget(entry: HomeBotsUnavailable) {
  const hostId = pairedHostIdOfBotsKey(entry.key)
  return entry.desktopLabel === undefined && hostId
    ? { hostId, hostName: entry.label }
    : { serverName: entry.label }
}

function offNotice(
  entries: readonly HomeBotsUnavailable[],
  t: Translate
): Extract<HomeBotsNotice, { kind: 'empty' }> {
  // Two computers that share a name are still two.
  const one = new Set(entries.map((entry) => entry.key)).size === 1 ? entries[0] : undefined
  if (!one) {
    return {
      kind: 'empty',
      title: t('home.bots.offManyTitle', 'Bots are off on your computers'),
      message: t(
        'home.bots.offManyBody',
        'To turn them on, open Orca on each computer and go to Settings › Bots › Enable bots.'
      )
    }
  }
  return {
    kind: 'empty',
    title: t('bots.new.botsOffOn', 'Bots are off on {{host}}', { host: one.label }),
    // A server's switch is in its paired computer's Settings › Bots.
    message: one.desktopLabel
      ? t(
          'home.bots.offServerBody',
          'To turn them on, open Orca on {{desktop}} and go to Settings › Bots › Enable bots on {{host}}.',
          { desktop: one.desktopLabel, host: one.label }
        )
      : t(
          'home.bots.offOneBody',
          'To turn them on, open Orca on {{host}} and go to Settings › Bots › Enable bots.',
          { host: one.label }
        )
  }
}
