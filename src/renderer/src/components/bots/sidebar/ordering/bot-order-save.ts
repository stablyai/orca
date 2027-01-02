import { refreshBotHost, updateBot } from '@/lib/bot-catalog'
import { readBotHostIds, readBotHostState, readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups, reorderBotGroups } from '@/lib/bot-group-list'
import { readBotListsRead } from '@/lib/bot-lists-read'
import {
  isSharedBotHost,
  setSharedBotSidebarOrder
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { settleAllOrThrowFirst } from '#shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { placeRanks } from '#shared/sidebar-list/place-ranks'
import { getHostKeyedBotSidebarEntries } from '../../hosts/bot-sidebar-entry-keys'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const READ_LIMIT_MS = 1_500

export const canSaveBotOrder = (entry: BotSidebarSelectionEntry): boolean => {
  const { hostId } = entry.kind === 'bot' ? entry.bot : entry.group
  return (entry.kind === 'bot' && isSharedBotHost(hostId)) || readBotHostState(hostId) === 'live'
}

/** Entries whose homes must be supplied to `saveBotOrder` so hidden or collapsed rows stay ranked. */
export function selectBotOrderKnownEntries<E>(args: {
  readonly visibleEntries: readonly E[]
  readonly allEntries: readonly E[]
  readonly windowScoped: boolean
  readonly hasPinned: boolean
  readonly hasHostSections: boolean
}): readonly E[] {
  return args.windowScoped || args.hasPinned || args.hasHostSections
    ? args.allEntries
    : args.visibleEntries
}

function saveRanks(ranked: readonly [BotSidebarSelectionEntry, number][]): Promise<unknown>[] {
  const writes: Promise<unknown>[] = []
  const groupOrders = new Map<ExecutionHostId, Map<string, number>>()
  for (const [entry, sidebarOrder] of ranked) {
    if (entry.kind === 'group') {
      const orders = groupOrders.get(entry.group.hostId) ?? new Map<string, number>()
      groupOrders.set(entry.group.hostId, orders.set(entry.group.id, sidebarOrder))
    } else {
      writes.push(
        isSharedBotHost(entry.bot.hostId)
          ? setSharedBotSidebarOrder(entry.bot.hostId, sidebarOrder)
          : updateBot(entry.bot, { sidebarOrder })
      )
    }
  }
  return [...writes, ...[...groupOrders].map((group) => reorderBotGroups(...group))]
}

/** The rows as saved now, with only `moved` put beside its new neighbor. */
function replayMove(now: readonly string[], shown: readonly string[], moved: string): string[] {
  const rest = now.filter((id) => id !== moved)
  const at = shown.indexOf(moved)
  const next = rest.indexOf(shown[at + 1] ?? '')
  return rest.toSpliced(next === -1 ? rest.indexOf(shown[at - 1] ?? '') + 1 : next, 0, moved)
}

/** Saves the order of the rows a window shows. One window at a time, on what the last one left on this
 *  computer; other computers' rows are as this window last read them. */
export async function saveBotOrder(
  shown: readonly string[],
  known: readonly BotSidebarSelectionEntry[],
  /** In Manual, the only row whose place changes. */
  moved?: string
): Promise<void> {
  const save = async (): Promise<void> => {
    // Only this computer (a web window's server), listed first: waiting for others loses the drop on quit.
    const [own] = readBotHostIds()
    const fresh = Promise.all([refreshBotHost(own), refreshBotHostGroups(own).catch(console.error)])
    await waitForPromiseWithSignal(fresh, AbortSignal.timeout(READ_LIMIT_MS)).catch(() => {})
    const homes = known.map(({ home }) => home)
    const every = getHostKeyedBotSidebarEntries(readBots(), readBotGroups(), homes)
    const complete =
      readBotListsRead() && every.length === readBots().length + readBotGroups().length
    const byId = new Map(every.map((entry) => [entry.id, entry]))
    const rows = every.map((entry) => ({
      id: entry.id,
      rank: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder
    }))
    const here = new Set(shown)
    const now = rows.flatMap(({ id }) => (here.has(id) ? [id] : []))
    const order =
      moved && now.includes(moved)
        ? replayMove(
            now,
            shown.filter((id) => byId.has(id)),
            moved
          )
        : shown
    let changes = placeRanks(rows, order)
    // Rows can't be numbered around others that aren't loaded or can't be saved.
    if (changes.some(({ id }) => !here.has(id) && (!complete || !canSaveBotOrder(byId.get(id)!)))) {
      changes = placeRanks(
        rows.filter(({ id }) => here.has(id)),
        order
      )
    }
    await settleAllOrThrowFirst(
      saveRanks(
        changes.flatMap(({ id, rank }) => {
          const entry = byId.get(id)!
          // A disconnected server's rows keep their place.
          return canSaveBotOrder(entry) ? [[entry, rank]] : []
        })
      )
    )
  }
  await (navigator.locks ? navigator.locks.request('orca.botOrder', save) : save())
}
