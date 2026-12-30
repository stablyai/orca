import type { AgentSessionConversationName } from '#shared/agent-session/agent-session-wire'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '@/store/types'

type Chats = ReadonlySet<string>
/** The computer each moved chat went on to, by session id, from every host that said so. */
const computers = new Map<string, string>()
// Around the map that is updated in place, so a change is one entry's work.
let snapshot: { computers: ReadonlyMap<string, string> } = { computers }
let noted = new Set<string>()
const listeners = new Set<(sessionIds: Chats) => void>()

export function noteMovedChat({ sessionId, movedTo }: AgentSessionConversationName): void {
  if (movedTo?.state === 'moved' && computers.get(sessionId) !== movedTo.installationId) {
    computers.set(sessionId, movedTo.installationId)
    noted.add(sessionId)
  }
}

/** Once per frame, which can bring hundreds of chats. */
export function publishMovedChats(): void {
  if (noted.size > 0) {
    const sessionIds = noted
    noted = new Set()
    snapshot = { computers }
    listeners.forEach((listener) => listener(sessionIds))
  }
}

export const readMovedChats = () => snapshot

export function subscribeMovedChats(listener: (sessionIds: Chats) => void): () => void {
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
