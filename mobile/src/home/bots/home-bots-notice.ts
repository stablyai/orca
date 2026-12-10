// What Home's Bots tab says beside its rows about the computers it can't list.
import { canonicalExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { cantReachLine } from '../../bots/host-bot-cant-reach-line'
import { pairedHostIdOfBotsKey } from '../../bots/host-bots-read'
import type { Translate } from '../../i18n/mobile-i18n'
import type {
  BotsListEndLine,
  OfflineBotHost
} from '../../worktree/workspace-list/workspace-list-types'
import type { HomeBots, HomeBotsUnavailable } from './home-bot-rows'

export type HomeBotsNotice =
  | { kind: 'waiting' }
  | { kind: 'empty'; title: string; message: string }
  /** Every computer is too old to list bots: the update notice for each. */
  | { kind: 'update'; entries: readonly HomeBotsUnavailable[] }
  | {
      kind: 'lines'
      lines: BotsListEndLine[]
      /** Computers too old to list bots, each shown as the update notice under the rows. */
      updates: readonly HomeBotsUnavailable[]
    }

/** What the tab says beside its rows: a wait for a first answer, one empty state when every computer
 *  is too old or switched off, else a quiet line per computer it can't list. */
export function homeBotsNotice(
  bots: Pick<HomeBots, 'rows' | 'unavailable' | 'listable' | 'awaiting'>,
  t: Translate,
  /** Shares offered to this account list above the rows, so the list isn't empty. */
  requests = false
): HomeBotsNotice {
  const empty = bots.rows.length === 0 && !requests
  if (empty && bots.awaiting) {
    return { kind: 'waiting' }
  }
  const reasons = bots.unavailable
  const only = reasons[0]?.reason
  if (
    empty &&
    !bots.listable &&
    (only === 'update' || only === 'off') &&
    reasons.every((entry) => entry.reason === only)
  ) {
    return emptyNotice(only, reasons, t)
  }
  // Down servers say so in one line together, which opens them to remove or look back at.
  const offlineServers = reasons.flatMap((entry) => offlineServerOf(entry) ?? [])
  const serversLine = cantReachLine(offlineServers, t)
  const lines: BotsListEndLine[] = [
    ...(empty ? [{ key: 'no-bots', text: t('bots.list.noBotsYet', 'No bots yet.') }] : []),
    ...reasons
      .filter((entry): entry is QuietReason => entry.reason !== 'update' && !offlineServerOf(entry))
      .map((entry) => ({ key: `${entry.reason}:${entry.key}`, text: endLine(entry, t) })),
    ...(serversLine ? [serversLine] : [])
  ]
  const updates = distinct(reasons.filter((entry) => entry.reason === 'update'))
  return { kind: 'lines', lines, updates }
}

// Two computers that share a name are still two; one computer listed twice is one.
function distinct(entries: readonly HomeBotsUnavailable[]): HomeBotsUnavailable[] {
  const seen = new Set<string>()
  return entries.filter((entry) => !seen.has(entry.key) && Boolean(seen.add(entry.key)))
}

type QuietReason = HomeBotsUnavailable & { reason: 'off' | 'unreachable' }

function endLine(entry: QuietReason, t: Translate): string {
  const host = entry.label
  switch (entry.reason) {
    case 'off':
      return t('bots.list.offEnd', 'Bots are off on {{host}}.', { host })
    case 'unreachable':
      return t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
        host
      })
  }
}

function emptyNotice(
  reason: 'update' | 'off',
  entries: readonly HomeBotsUnavailable[],
  t: Translate
): HomeBotsNotice {
  // Two computers that share a name are still two.
  const one = new Set(entries.map((entry) => entry.key)).size === 1 ? entries[0] : undefined
  if (reason === 'update') {
    return { kind: 'update', entries: distinct(entries) }
  }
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

/** A relayed server that can't be reached, by its `hostBotsKey`; a paired computer's own is undefined. */
function offlineServerOf(entry: HomeBotsUnavailable): OfflineBotHost | undefined {
  const pairedHostId = pairedHostIdOfBotsKey(entry.key)
  if (entry.reason !== 'unreachable' || entry.desktopLabel === undefined || !pairedHostId) {
    return undefined
  }
  const hostId = canonicalExecutionHostId(entry.key.slice(pairedHostId.length + 1))
  return hostId ? { hostId, label: entry.label, pairedHostId } : undefined
}
