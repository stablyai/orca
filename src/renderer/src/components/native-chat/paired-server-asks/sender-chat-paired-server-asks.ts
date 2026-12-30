// Matches asks sent from a chat to paired computers against the held prompts on receiving computers
// this window can act on, using the exact same installation-id match as "Waiting for you".
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { botRequestCardOf } from '../../../../../shared/bots/requests/bot-request-card'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PairedServerAskCard } from '../../../../../shared/rpc-contract/paired-server-asks-params'
import {
  hostWithInstallation,
  type PairedServerHostRead
} from '@/components/bots/hosts/paired-server-host-match'

export type SenderChatClientAsk = {
  messageId: string
  installationId: string
}

export type PairedServerAskEntry = {
  hostId: ExecutionHostId
  card: PairedServerAskCard
}

export function pairedServerAskEntryKey(hostId: ExecutionHostId, messageId: string): string {
  return `${hostId}\u0000${messageId}`
}

/** Client-ask message ids and target computer installation ids present in this chat's journal. */
export function clientAsksFromJournal(
  items: readonly { body: AgentJournalItemBody }[]
): SenderChatClientAsk[] {
  const seen = new Set<string>()
  const asks: SenderChatClientAsk[] = []
  for (const item of items) {
    const request = botRequestCardOf(item.body)
    if (!request?.client || !request.messageId || seen.has(request.messageId)) {
      continue
    }
    seen.add(request.messageId)
    asks.push({
      messageId: request.messageId,
      installationId: request.client.installationId
    })
  }
  return asks
}

/** Receiving computers this window can act on for at least one ask in this chat. */
export function senderChatReceivingHosts(
  clientAsks: readonly SenderChatClientAsk[],
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>
): ExecutionHostId[] {
  const hosts = new Set<ExecutionHostId>()
  for (const ask of clientAsks) {
    const hostId = hostWithInstallation(reads, ask.installationId)
    if (hostId !== null) {
      hosts.add(hostId)
    }
  }
  return [...hosts].sort()
}

/** Held prompts on receiving computers that hold an ask from this chat; targets this chat's oldest
 *  held ask behind each prompt so Allow once / Not now answer what the viewer is looking at. */
export function resolveSenderChatPairedServerAsks({
  clientAsks,
  reads,
  cardsByHost
}: {
  clientAsks: readonly SenderChatClientAsk[]
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>
  cardsByHost: ReadonlyMap<ExecutionHostId, readonly PairedServerAskCard[]>
}): PairedServerAskEntry[] {
  const messageIdsByHost = new Map<ExecutionHostId, Set<string>>()
  for (const ask of clientAsks) {
    const hostId = hostWithInstallation(reads, ask.installationId)
    if (hostId === null) {
      continue
    }
    let ids = messageIdsByHost.get(hostId)
    if (!ids) {
      ids = new Set()
      messageIdsByHost.set(hostId, ids)
    }
    ids.add(ask.messageId)
  }
  const entries: PairedServerAskEntry[] = []
  for (const [hostId, messageIds] of messageIdsByHost) {
    const cards = cardsByHost.get(hostId)
    if (!cards || cards.length === 0) {
      continue
    }
    for (const card of cards) {
      const waiting = card.waitingMessageIds ?? [card.messageId]
      const matchedId = waiting.find((id) => messageIds.has(id))
      if (!matchedId) {
        continue
      }
      entries.push({
        hostId,
        card: matchedId === card.messageId ? card : { ...card, messageId: matchedId }
      })
    }
  }
  return entries
}

/** Combines Home chat and sender-chat prompts without duplicating the same held card. */
export function mergePairedServerAskEntries(
  homeHostId: ExecutionHostId | null,
  homeCards: readonly PairedServerAskCard[],
  senderEntries: readonly PairedServerAskEntry[]
): PairedServerAskEntry[] {
  const seen = new Set<string>()
  const merged: PairedServerAskEntry[] = []
  if (homeHostId !== null) {
    for (const card of homeCards) {
      const key = pairedServerAskEntryKey(homeHostId, card.messageId)
      if (!seen.has(key)) {
        seen.add(key)
        merged.push({ hostId: homeHostId, card })
      }
    }
  }
  for (const entry of senderEntries) {
    const key = pairedServerAskEntryKey(entry.hostId, entry.card.messageId)
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(entry)
    }
  }
  return merged
}
