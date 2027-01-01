import type { AgentSessionConversationName as Name } from '#shared/agent-session/agent-session-wire'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '@/store/types'

type Listener = (m: readonly string[]) => void
const KEY = 'orca:local-moved-chats:v1'
const [map, listeners] = [new Map<string, string>(), new Set<Listener>()]
const computerOf = (id: string) => map.get(id)
const snap = () => ({ installations: [...new Set(map.values())], computerOf })
let [hydrated, snapshot] = [false, snap()]
const store = <T>(fn: (s: Storage) => T) => {
  try {
    return fn(localStorage)
  } catch {
    return undefined
  }
}
export const readMovedChats = () => {
  if (!hydrated) {
    hydrated = true
    const raw: unknown = store((s) => JSON.parse(s.getItem(KEY) ?? 'null'))
    const rows = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw) : []
    rows.forEach(([k, v]) => typeof v === 'string' && v && map.set(k, v))
    snapshot = map.size ? snap() : snapshot
  }
  return snapshot
}
export function publishMovedChats(_host: ExecutionHostId, names: readonly Name[]): void {
  readMovedChats()
  const moved = names.flatMap(({ sessionId: c, movedTo: to }) => {
    const id = to?.state === 'moved' && map.get(c) !== to.installationId ? to.installationId : ''
    return id ? (map.set(c, id), [c]) : []
  })
  if (moved.length > 0) {
    store((s) => s.setItem(KEY, JSON.stringify(Object.fromEntries(map))))
    snapshot = snap()
    listeners.forEach((fn) => fn(moved))
  }
}
export const subscribeMovedChats = (fn: Listener) => (listeners.add(fn), () => listeners.delete(fn))
export function resetMovedChatsForTests(keep = false): void {
  ;[map, listeners].forEach((c) => c.clear())
  ;[hydrated, snapshot] = [false, snap()]
  return keep ? undefined : void store((s) => s.removeItem(KEY))
}
export const COMPUTER_FIELDS = [
  'ownLineageInstallationId',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'runtimeStatusByEnvironmentId'
] as const satisfies readonly (keyof AppState)[]
type ComputerState = Pick<AppState, (typeof COMPUTER_FIELDS)[number]>
export function environmentOfComputer(s: ComputerState, id: string): string | null | undefined {
  const [own, verified] = [s.ownLineageInstallationId, lastVerifiedRuntimeStatus]
  const envId = (e: ComputerState['runtimeEnvironments'][number]) =>
    verified(s.runtimeStatusByEnvironmentId.get(e.id))?.hostDescriptor?.installationId ??
    e.installationId
  const found = id === own ? '' : s.runtimeEnvironments.find((e) => envId(e) === id)?.id
  return found ?? (own && s.runtimeEnvironmentCatalogHydrated ? null : undefined)
}
