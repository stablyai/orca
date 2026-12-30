import type { AgentSessionConversationName } from '#shared/agent-session/agent-session-wire'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '@/store/types'

type MovedChat = { chat: string; host: ExecutionHostId; workspace: string }

/** The computer each moved chat went on to, by session id, from every host that said so. */
const computers = new Map<string, string>()
const installations = new Set<string>()
// The map changes in place, so memoized readers need a new function after each change.
const readComputers = () => ({
  installations: [...installations],
  computerOf: (sessionId: string) => computers.get(sessionId)
})
let snapshot = readComputers()
const listeners = new Set<(moved: readonly MovedChat[]) => void>()

/** The names that changed in one frame, which can bring hundreds. */
export function publishMovedChats(
  host: ExecutionHostId,
  names: readonly AgentSessionConversationName[]
): void {
  const moved: MovedChat[] = []
  for (const { sessionId: chat, movedTo: to } of names) {
    if (to?.state === 'moved' && computers.get(chat) !== to.installationId) {
      computers.set(chat, to.installationId)
      installations.add(to.installationId)
      moved.push({ chat, host, workspace: to.workspaceId })
    }
  }
  if (moved.length > 0) {
    snapshot = readComputers()
    listeners.forEach((listener) => listener(moved))
  }
}

export const readMovedChats = () => snapshot

export function subscribeMovedChats(listener: (moved: readonly MovedChat[]) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const COMPUTER_FIELDS = [
  'ownLineageInstallationId',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'runtimeStatusByEnvironmentId'
] as const satisfies readonly (keyof AppState)[]

/** The environment a computer is paired as: '' for this one, null for none, undefined until known. */
export function environmentOfComputer(
  state: Pick<AppState, (typeof COMPUTER_FIELDS)[number]>,
  installationId: string
): string | null | undefined {
  const own = state.ownLineageInstallationId
  if (installationId === own) {
    return ''
  }
  const paired = state.runtimeEnvironments.find(({ id, installationId: saved }) => {
    const status = lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(id))
    return (status?.hostDescriptor?.installationId ?? saved) === installationId
  })
  return paired?.id ?? (own && state.runtimeEnvironmentCatalogHydrated ? null : undefined)
}
