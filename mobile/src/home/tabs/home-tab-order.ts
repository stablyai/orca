import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'

/** Everything the owner can place, in the order someone with bots starts from. */
const HOME_DESTINATIONS = [
  'bots',
  'agents',
  'workspaces',
  'usage',
  'activity',
  'automations',
  'tasks',
  'artifacts'
] as const
export type HomeDestinationId = (typeof HOME_DESTINATIONS)[number]

/** How many of them get their own slot in the bar; the rest open from More. */
export const HOME_BAR_SLOTS = 4

/** What the owner's computers are used for, which picks the bar until they arrange it themselves. */
export type HomeUse = { bots: boolean; tasks: boolean }

/** Without bots, Threads leads and the free slot goes to Tasks, or to Automations with Tasks off. */
export function defaultHomeTabOrder({ bots, tasks }: HomeUse): readonly HomeDestinationId[] {
  if (bots) {
    return HOME_DESTINATIONS
  }
  const [slot, spare] = tasks
    ? (['tasks', 'automations'] as const)
    : (['automations', 'tasks'] as const)
  return ['agents', 'workspaces', slot, 'usage', 'activity', 'bots', spare, 'artifacts']
}

export const HOME_TAB_ORDER_KEY = 'orca:homeTabOrder:v1'
export const HOME_USE_KEY = 'orca:homeUse:v1'

const isDestination = (value: unknown): value is HomeDestinationId =>
  HOME_DESTINATIONS.some((id) => id === value)

function parsed(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** Workspaces were a part of Threads, so an order saved then has them right after it. */
const withWorkspaces = (order: readonly HomeDestinationId[]): readonly HomeDestinationId[] =>
  order.includes('workspaces')
    ? order
    : order.flatMap((id) => (id === 'agents' ? [id, 'workspaces' as const] : [id]))

// What Reset saved while Feed led the bar: no choice of the owner's.
const RESET_BESIDE_FEED = [
  'bots',
  'agents',
  'activity',
  'usage',
  'automations',
  'tasks',
  'artifacts'
]

/** The owner's own order, or null when they never made one. Unknown and repeated ids drop out; ones it
 *  predates join the end, under More. */
function decodeOrder(raw: string | null): readonly HomeDestinationId[] | null {
  const order = parsed(raw)
  return Array.isArray(order) && !areStructurallyEqual(order, RESET_BESIDE_FEED)
    ? [...new Set([...withWorkspaces(order.filter(isDestination)), ...HOME_DESTINATIONS])]
    : null
}

function decodeUse(raw: string | null): HomeUse | null {
  const use = parsed(raw)
  return typeof use === 'object' &&
    use !== null &&
    'bots' in use &&
    'tasks' in use &&
    typeof use.bots === 'boolean' &&
    typeof use.tasks === 'boolean'
    ? { bots: use.bots, tasks: use.tasks }
    : null
}

/** Applies a reorder of the listed ids; ones not listed (Artifacts, when no computer has it) keep their place. */
export function withListedOrder(
  order: readonly HomeDestinationId[],
  listed: readonly HomeDestinationId[]
): HomeDestinationId[] {
  let at = 0
  return order.map((id) => (listed.includes(id) ? listed[at++]! : id))
}

/** `own`: arranged by the owner, so what they use no longer moves it. */
type HomeTabOrder = { order: readonly HomeDestinationId[]; own: boolean }

let own: readonly HomeDestinationId[] | null = null
let savedOwn: readonly HomeDestinationId[] | null = null
let use: HomeUse | null = null
let savedUse: HomeUse | null = null
// A choice made while the saved one is still loading wins over the stale read.
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = createListenerSet()

const derive = (): HomeTabOrder => ({
  order: own ?? defaultHomeTabOrder(use ?? { bots: true, tasks: true }),
  own: own !== null
})
let current = derive()

function publish(): void {
  current = derive()
  listeners.notify()
}

/** Takes the boot batch's reads, so the bar's first frame already has its order. */
export function seedHomeTabOrder(
  readOrder: Promise<string | null>,
  readUse: Promise<string | null>
): void {
  void Promise.all([readOrder, readUse]).then(
    ([order, used]) => {
      if (revision === 0) {
        savedOwn = decodeOrder(order)
        own = savedOwn
      }
      if (use === null) {
        savedUse = decodeUse(used)
        use = savedUse
      }
      publish()
    },
    () => undefined
  )
}

/** Saves the owner's order; null goes back to the one that follows what they use. */
export function setHomeTabOrder(
  next: readonly HomeDestinationId[] | null,
  onFailure: () => void
): void {
  const change = ++revision
  own = next
  publish()
  writeChain = writeChain.then(async () => {
    try {
      await (next === null
        ? AsyncStorage.removeItem(HOME_TAB_ORDER_KEY)
        : AsyncStorage.setItem(HOME_TAB_ORDER_KEY, JSON.stringify(next)))
      savedOwn = next
    } catch {
      if (change === revision) {
        own = savedOwn
        publish()
        onFailure()
      }
    }
  })
}

/** Remembers what the owner uses. Only the first answer moves the bar at once; a later one waits for the
 *  next launch, so tabs never trade places under a finger. */
export function recordHomeUse(next: HomeUse): void {
  if (areStructurallyEqual(savedUse, next)) {
    return
  }
  savedUse = next
  if (use === null) {
    use = next
    publish()
  }
  // Lost, it is worked out again next launch.
  void AsyncStorage.setItem(HOME_USE_KEY, JSON.stringify(next)).catch(() => undefined)
}

const read = (): HomeTabOrder => current

export function useHomeTabOrder(): HomeTabOrder {
  return useSyncExternalStore(listeners.subscribe, read, read)
}
