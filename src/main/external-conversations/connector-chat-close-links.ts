// Strict physical link-row inspection for opt-in connector chat close (fail-closed on duplicates or malformed records).
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AgentPaneWorkspace } from '../agent-hooks/observations/agent-transition-detector'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { chatPaneKey } from './external-conversation-chat'
import type {
  ExternalConversationLinkStore,
  LinkedConversation
} from './external-conversation-links'
import { parseExternalConversationLink } from './external-conversation-link-parser'

export type PhysicalLinkMatch = LinkedConversation & {
  /** Exact raw object reference stored in the workspace array, to spot remove-and-recreate races. */
  rawRef: object
}

export type PhysicalLinkInspection =
  | { kind: 'none' }
  | { kind: 'one'; match: PhysicalLinkMatch }
  | { kind: 'ambiguous' }
  | { kind: 'malformed' }

const GUARDED_RAW_FIELDS = [
  'pendingAgentSwitch',
  'adoptedTurn',
  'mirrorPosts',
  'mirrorHeld',
  'leaveLine',
  'muted',
  'account',
  'agentSwitchFence'
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rawEntryReferencesTarget(
  entry: Record<string, unknown>,
  targetSessionIds: ReadonlySet<string>,
  targetPaneKeys: ReadonlySet<string>
): boolean {
  return (
    (typeof entry.sessionId === 'string' && targetSessionIds.has(entry.sessionId)) ||
    (typeof entry.paneKey === 'string' && targetPaneKeys.has(entry.paneKey))
  )
}

function parserDroppedGuardedField(
  raw: Record<string, unknown>,
  parsed: ExternalConversationLink
): boolean {
  for (const field of GUARDED_RAW_FIELDS) {
    if (raw[field] !== undefined && parsed[field] === undefined) {
      return true
    }
  }
  return false
}

function* rawLinkWorkspaces(
  store: ExternalConversationLinkStore
): Generator<{ workspace: AgentPaneWorkspace; rawLinks: unknown; unreadable: boolean }> {
  const hosts = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    ...store.getRepos().map(getRepoExecutionHostId)
  ])
  for (const hostId of hosts) {
    const sshHostId = hostId === LOCAL_EXECUTION_HOST_ID ? null : hostId
    for (const [worktreeId, meta] of Object.entries(readAllWorktreeMetaForHost(store, hostId))) {
      yield {
        workspace: { worktreeId, sshHostId },
        rawLinks: meta.externalConversations,
        unreadable:
          meta.externalConversations === undefined && meta.externalConversationsUnreadable === true
      }
    }
  }
  for (const folder of store.getFolderWorkspaces!()) {
    yield {
      workspace: { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null },
      rawLinks: folder.externalConversations,
      unreadable:
        folder.externalConversations === undefined &&
        folder.externalConversationsUnreadable === true
    }
  }
}

/** Scans physical workspace link rows without collapsing duplicates; fails closed on malformed relevant rows. */
export function inspectPhysicalLinksForClose(
  store: ExternalConversationLinkStore,
  liveBot: Bot,
  chatIds: readonly string[]
): PhysicalLinkInspection {
  const botWorkspaceId = folderWorkspaceKey(liveBot.folderWorkspaceId)
  const targetSessions = new Set(chatIds)
  const targetPanes = new Set(chatIds.map(chatPaneKey))
  const matches: PhysicalLinkMatch[] = []
  const allParsed: { workspace: AgentPaneWorkspace; link: ExternalConversationLink }[] = []

  for (const { workspace, rawLinks, unreadable } of rawLinkWorkspaces(store)) {
    const isBotWorkspace = workspace.sshHostId === null && workspace.worktreeId === botWorkspaceId
    if (unreadable) {
      if (isBotWorkspace) {
        return { kind: 'malformed' }
      }
      continue
    }
    if (rawLinks === undefined || rawLinks === null) {
      continue
    }
    if (!Array.isArray(rawLinks)) {
      if (isBotWorkspace) {
        return { kind: 'malformed' }
      }
      continue
    }
    for (const raw of rawLinks) {
      if (!isRecord(raw)) {
        if (isBotWorkspace) {
          return { kind: 'malformed' }
        }
        continue
      }
      const referencesTarget = rawEntryReferencesTarget(raw, targetSessions, targetPanes)
      const parsed = parseExternalConversationLink(raw)
      if (!parsed) {
        if (referencesTarget || isBotWorkspace) {
          return { kind: 'malformed' }
        }
        continue
      }
      allParsed.push({ workspace, link: parsed })
      if (
        referencesTarget ||
        targetSessions.has(parsed.sessionId) ||
        targetPanes.has(parsed.paneKey)
      ) {
        if (parserDroppedGuardedField(raw, parsed)) {
          return { kind: 'malformed' }
        }
        matches.push({ workspace, link: parsed, rawRef: raw })
      }
    }
  }

  if (matches.length === 0) {
    return { kind: 'none' }
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous' }
  }
  const single = matches[0]!
  // Reject if any other physical row anywhere shares the same external conversation key.
  const sameKeyCount = allParsed.filter(
    ({ link }) => link.source === single.link.source && link.externalId === single.link.externalId
  ).length
  if (sameKeyCount !== 1) {
    return { kind: 'ambiguous' }
  }
  return { kind: 'one', match: single }
}

/** Verifies that `match` belongs strictly to `liveBot`'s local home workspace and `sessionId` as a side chat. */
export function isSameBotSideThreadLink(
  match: PhysicalLinkMatch,
  liveBot: Bot,
  sessionId: OrcaSessionId
): boolean {
  const { workspace, link } = match
  return (
    workspace.sshHostId === null &&
    workspace.worktreeId === folderWorkspaceKey(liveBot.folderWorkspaceId) &&
    link.sessionId === sessionId &&
    link.paneKey === chatPaneKey(sessionId) &&
    link.bot?.kind === 'bot' &&
    link.bot.botId === liveBot.id
  )
}
