import { randomUUID } from 'node:crypto'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import {
  detachProviderRelayToDaemon,
  KeptProviderRelayUnreachableError,
  registerReattachableProviderRelayAgent,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import type { PooledRelayRun } from '../../provider-relay/provider-relay-pooled-runs'
import type { SharedProviderRelayAgent } from '../../provider-relay/provider-relay-shared-agents'
import { isJsonRpcAnswerAbove } from '../../provider-relay/relayed-json-rpc-lines'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  acpSharedRelayAttemptId,
  acpSharedRelayChatKeyForAttempt,
  adoptAcpKeptTempFolderForRelay,
  type AcpKeptTempFolder
} from '../launch/acp-kept-temp-folders'
import { sweepAcpKeptTempRoot } from '../launch/acp-kept-temp-sweep'
import { acpRelayKeep } from '../process/acp-kept-agent-state'
import type { acpRelayFloorsBySession } from '../process/acp-relay-turns'
import { acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
import type {
  AcpSharedServerProcess,
  AcpSharedServerRelayedLaunch,
  AcpSharedServerRelayPlacement
} from './acp-shared-server-types'

export const acpSharedRelayAgent = (agent: string): string => `acp-shared:${agent}`

export type StopKeptAcpSharedChat = (input: {
  sessionId: string
  run: PooledRelayRun
  providerSessionId?: string
}) => Promise<boolean>

let sharedRelayCallbacks:
  | (SharedProviderRelayAgent & { stopKeptChat?: StopKeptAcpSharedChat })
  | null = null
export const onAcpSharedRelayChats = (
  callbacks: SharedProviderRelayAgent & { stopKeptChat?: StopKeptAcpSharedChat }
): void => {
  sharedRelayCallbacks = callbacks
}
export const stopKeptAcpSharedChat: StopKeptAcpSharedChat = (input) =>
  sharedRelayCallbacks?.stopKeptChat
    ? sharedRelayCallbacks.stopKeptChat(input)
    : Promise.resolve(true)
registerReattachableProviderRelayAgent(acpSharedRelayAgent('antigravity'), {
  provider: 'antigravity',
  opensEnded: true,
  shared: {
    dropped: (chatKey, relay) => sharedRelayCallbacks?.dropped(chatKey, relay),
    holds: (chatKey, relayId) => sharedRelayCallbacks?.holds?.(chatKey, relayId) ?? true
  }
})

export async function prepareSharedRelayTempFolder(input: {
  dataDirectory: string
  agent: string
  accountKey?: string
  logger?: StructuredAgentSessionLogger
  attach?: KeptProviderRelay
  poolKey: string
  root: string
}): Promise<{ attemptId: string; chatKey: string; folder?: AcpKeptTempFolder }> {
  const { attach } = input
  const attemptId = attach
    ? (acpSharedRelayAttemptId(attach.info.chatKey, input.agent) ?? randomUUID())
    : randomUUID()
  const chatKey = attach
    ? attach.info.chatKey
    : acpSharedRelayChatKeyForAttempt(input.agent, attemptId)
  if (attach) {
    const daemonInstance = attach.channel.client.getDaemonIdentity()?.launchNonce ?? ''
    const folder =
      (await adoptAcpKeptTempFolderForRelay({
        ...input,
        attemptId,
        relayId: attach.info.relayId,
        daemonInstance
      })) ?? undefined
    return { attemptId, chatKey, ...(folder ? { folder } : {}) }
  }
  let preserved = 0
  for await (const batch of sweepAcpKeptTempRoot(input.root, { logger: input.logger })) {
    preserved += batch.preserved
  }
  if (preserved > 0) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  return { attemptId, chatKey }
}

export function buildSharedRelayProcessOptions(input: {
  agent: string
  chatKey: string
  dialect?: AcpLaunchSpec['dialect']
  launchNote?: string
  attach?: KeptProviderRelay
  floors: ReturnType<typeof acpRelayFloorsBySession>
  getFloor: () => number
  durable: (force: boolean) => Promise<boolean>
}) {
  const only: 'reattach' | 'spawn' = input.attach ? 'reattach' : 'spawn'
  return {
    chatKey: input.chatKey,
    markers: {
      ...acpRelayWorkMarkers(input.agent),
      agent: acpSharedRelayAgent(input.agent),
      ackFloor: input.floors.ackFloor,
      continuation: input.floors.continuation
    },
    keep: {
      ...acpRelayKeep(input.dialect ?? {}, { perSession: true }),
      ...(input.launchNote !== undefined ? { note: input.launchNote } : {})
    },
    passWhileHeld: (line: string) => isJsonRpcAnswerAbove(line, input.getFloor()),
    only,
    ...(input.attach ? { attach: input.attach } : {}),
    servesManyFolders: true,
    durable: input.durable
  }
}

async function handBackReattached(
  relayed: { child: RelayedProviderChild; keep?: () => Promise<void> },
  chatKey: string
): Promise<void> {
  if (relayed.keep) {
    await relayed.keep()
  } else {
    await detachProviderRelayToDaemon(chatKey, () => null, { idleStopMs: 60_000, forgettable: [] })
    relayed.child.dropHeldOutput()
  }
}

export async function failRelayedPlacement(
  relayed: {
    reattached: boolean
    child: RelayedProviderChild
    keep?: () => Promise<void>
    managed: ManagedProviderProcess
  },
  finishUnused: () => Promise<void>,
  releaseClaim: () => void,
  finishUnanswered: () => void,
  chatKey: string
): Promise<never> {
  if (relayed.reattached) {
    await handBackReattached(relayed, chatKey)
    await finishUnused()
  } else {
    releaseClaim()
    await relayed.managed.close().catch(() => undefined)
    finishUnanswered()
  }
  throw new KeptProviderRelayUnreachableError(chatKey)
}

export async function cancelRelayedLaunch(
  relayed: { reattached: boolean; child: RelayedProviderChild; keep?: () => Promise<void> },
  managed: AcpSharedServerProcess,
  chatKey: string,
  finishUnused: () => Promise<void>,
  settleOwner: () => void,
  launchFinished: { resolve(): void },
  onUnproven?: () => void
): Promise<void> {
  if (relayed.reattached) {
    await handBackReattached(relayed, chatKey)
    await finishUnused()
    return
  }
  const result = await managed.close().catch(() => null)
  if (result?.root === 'exited' || managed.rootVerdict === 'exited') {
    settleOwner()
  } else {
    managed.onExit(settleOwner)
    onUnproven?.()
  }
  launchFinished.resolve()
}

export function wrapRelayedManagedProcess(
  relayed: { managed: ManagedProviderProcess; child: RelayedProviderChild; reattached: boolean },
  folder: AcpKeptTempFolder | undefined,
  releaseClaim: () => void,
  withProof: (
    managed: ManagedProviderProcess,
    folder: AcpKeptTempFolder,
    noteOwnerExited: () => void,
    releaseClaim: () => void
  ) => AcpSharedServerProcess
): AcpSharedServerProcess {
  if (!relayed.reattached) {
    relayed.child.releaseOutput()
  }
  if (folder) {
    const onOwnerExited = (): void => {
      relayed.child.dropHeldOutput()
      relayed.child.releaseOutput()
      relayed.child.noteOwnerExited()
    }
    return withProof(relayed.managed, folder, onOwnerExited, releaseClaim)
  }
  relayed.managed.onExit(releaseClaim)
  relayed.child.once(RELAYED_CHILD_HANDED_OFF, releaseClaim)
  return relayed.managed
}

export const RELAY_FALLBACK_EXIT = {
  code: null,
  signal: null,
  processless: false,
  outcomeLost: true
} as const

export function buildRelayedLaunchResult(
  relayed: { child: RelayedProviderChild; reattached: boolean },
  managed: AcpSharedServerProcess,
  chatKey: string,
  floors: ReturnType<typeof acpRelayFloorsBySession>,
  setDurable: (fn: (force: boolean) => Promise<boolean>) => void,
  placement: AcpSharedServerRelayPlacement,
  serverStartTimeMs: number | null,
  settleOwner: () => void,
  serverKey?: string
): AcpSharedServerRelayedLaunch {
  managed.onExit(settleOwner)
  relayed.child.once(RELAYED_CHILD_HANDED_OFF, settleOwner)
  const start = serverStartTimeMs !== null ? { agentStartTimeMs: serverStartTimeMs } : {}
  return {
    kind: 'relayed',
    managed,
    child: relayed.child,
    chatKey,
    reattached: relayed.reattached,
    floors,
    setDurable,
    placement: { ...placement, ...start },
    ...(serverKey ? { serverKey } : {}),
    adoptOwner: settleOwner
  }
}
