// One host's bot listing read: its bots, their workers' lineage, and the per-bot facts a read covers.
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { readHostMethodReply } from '../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { newBotRefusal, type HostBotListing } from './host-bot-listing'
import {
  botHomeLinksRead,
  botOwnChatsRead,
  botUpNextUnseenRead,
  workspaceLineageRead
} from './host-bots-operations'
import { readHostBots } from './host-bots-read'
import { groupList } from './bot-group-operations'
import { readHostAccessRequests } from './bot-access-request-operations'

export type ListingTarget = {
  hostId: ExecutionHostId
  hostLabel: string
  client: RpcClient
  key: string
  installationId?: string
}

/** Which per-bot facts a listing read covers beside the bots: thread links, and own work
 *  (`bots.chats.own`: side chats and others' work). Threads imply own work. */
export type ListingFacts = { threads: boolean; ownWork: boolean }
export const ALL_FACTS: ListingFacts = { threads: true, ownWork: true }
export const NO_FACTS: ListingFacts = { threads: false, ownWork: false }

/** A host's bots with their workers' lineage; a host older than the page gets a line instead, and
 *  this computer's failed read says so. */
export async function readHostBotListing(
  target: ListingTarget,
  isServer: boolean,
  /** Whether to read thread links too, and whether to read side chats and others' work. */
  reads: ListingFacts,
  assertCurrent: () => void
): Promise<HostBotListing | null> {
  const { threads } = reads
  const ownWork = reads.threads || reads.ownWork
  const named = { hostId: target.hostId, hostLabel: target.hostLabel }
  // A server's failed read keeps its folders in Projects, as `shownHostBotListings` says.
  const failed: HostBotListing | null = isServer ? null : { kind: 'read-failed', ...named }
  const bots = await readHostBots(target.client, target.key, { beforeSend: assertCurrent })
  if (bots.kind === 'no-capability') {
    return {
      kind: 'update-needed',
      ...named,
      ...(target.installationId ? { installationId: target.installationId } : {})
    }
  }
  if (bots.kind !== 'bots') {
    return failed
  }
  // Only a host with bots is asked for their workers' lineage.
  const lineageReply = await workspaceLineageRead.request(target.client).catch(() => null)
  const lineage = lineageReply && readHostMethodReply(lineageReply, workspaceLineageRead.interpret)
  if (lineage?.kind !== 'answered') {
    return failed
  }
  const links = lineage.value
  const [unseenReply, linksReply, ownChatsReply, accessRequests] = await Promise.all([
    botUpNextUnseenRead.request(target.client).catch(() => null),
    threads ? botHomeLinksRead.request(target.client).catch(() => null) : null,
    ownWork ? botOwnChatsRead.request(target.client).catch(() => null) : null,
    // Off, the host lists no bots and its list would ask the cloud for nothing it shows.
    bots.enabled && bots.bots.length > 0 ? readHostAccessRequests(target.client) : null
  ])
  const ownChats = ownChatsReply && readHostMethodReply(ownChatsReply, botOwnChatsRead.interpret)
  const threadLinks = linksReply && readHostMethodReply(linksReply, botHomeLinksRead.interpret)
  const groups = await groupList
    .request(target.client, undefined)
    .then((reply) => groupList.interpret(reply).groups)
    .catch(() => null)
  const unseen = unseenReply && readHostMethodReply(unseenReply, botUpNextUnseenRead.interpret)
  const createRefusal = newBotRefusal(bots, true)
  return {
    kind: 'listed',
    ...(unseen?.kind === 'answered' ? { unseen: unseen.value.unseen } : {}),
    ...(threadLinks?.kind === 'answered' ? { links: threadLinks.value } : {}),
    ...(ownChats?.kind === 'answered' ? { ownChats: ownChats.value.chats } : {}),
    ...(ownChats?.kind === 'answered' && ownChats.value.lastChatActivityAt
      ? { lastChatActivityAt: ownChats.value.lastChatActivityAt }
      : {}),
    ...(ownChats?.kind === 'answered' && ownChats.value.othersWork
      ? { othersWork: ownChats.value.othersWork }
      : {}),
    ...(accessRequests ? { accessRequests } : {}),
    waits: bots.waits,
    needsYou: bots.needsYou,
    needsYouChangeInMs: bots.needsYouChangeInMs,
    hostId: target.hostId,
    hostLabel: target.hostLabel,
    ...(target.installationId ? { installationId: target.installationId } : {}),
    bots: bots.bots,
    hideBotCreated: bots.hideBotCreated,
    view: bots.view,
    workspaceLineage: links.workspaceLineage,
    worktreeLineage: links.lineage,
    ...(createRefusal ? { createRefusal } : {}),
    takesTemplates: bots.takesTemplates,
    // Groups read on their own: a failed read leaves them out, and the list reads again.
    ...(groups ? { groups } : {})
  }
}
