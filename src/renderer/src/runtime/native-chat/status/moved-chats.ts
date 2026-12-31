import type { AgentSessionConversationName as Name } from '#shared/agent-session/agent-session-wire'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '@/store/types'

const [computers, installations] = [new Map<string, string>(), new Set<string>()]
const listeners = new Set<(moved: readonly string[]) => void>()
const computerOf = (id: string) => computers.get(id)
const read = () => ({ installations: [...installations], computerOf })
let snapshot = read()
export function publishMovedChats(_host: ExecutionHostId, names: readonly Name[]): void {
  const moved: string[] = []
  for (const { sessionId: chat, movedTo: to } of names) {
    if (to?.state === 'moved' && computers.get(chat) !== to.installationId) {
      computers.set(chat, to.installationId)
      installations.add(to.installationId)
      moved.push(chat)
    }
  }
  if (moved.length > 0) {
    snapshot = read()
    listeners.forEach((listener) => listener(moved))
  }
}
export const readMovedChats = () => snapshot
export const subscribeMovedChats = (listener: (moved: readonly string[]) => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function resetMovedChatsForTests(): void {
  ;[computers, installations, listeners].forEach((c) => c.clear())
  snapshot = read()
}
export const COMPUTER_FIELDS = [
  'ownLineageInstallationId',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'runtimeStatusByEnvironmentId'
] as const satisfies readonly (keyof AppState)[]
type ComputerState = Pick<AppState, (typeof COMPUTER_FIELDS)[number]>
export function environmentOfComputer(s: ComputerState, id: string): string | null | undefined {
  const own = s.ownLineageInstallationId
  if (id === own) {
    return ''
  }
  const paired = s.runtimeEnvironments.find(
    ({ id: env, installationId: saved }) =>
      (lastVerifiedRuntimeStatus(s.runtimeStatusByEnvironmentId.get(env))?.hostDescriptor
        ?.installationId ?? saved) === id
  )
  return paired?.id ?? (own && s.runtimeEnvironmentCatalogHydrated ? null : undefined)
}
