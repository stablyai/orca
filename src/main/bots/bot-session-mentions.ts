import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import {
  botMentionContext,
  botMentionTokens,
  mentionedBots,
  mentionedClientBots,
  mentionedServerBots,
  type BotMentionChat
} from '../../shared/bots/bot-mention-context'
import {
  botWorkspaceMentionContext,
  stripQuotedMessageSpans,
  workspaceMentionTokens,
  type BotWorkspaceContextEntry,
  type WorkspaceMention
} from '../../shared/bots/bot-workspace-mention-context'
import { soulSpecialty } from '../../shared/bot-roster'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { messageWords } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { KnownPairedBotRoster } from './paired-bot-rosters'

const WORKSPACE_LOOKUP_TIMEOUT_MS = 500

/** A picked chat as the host's own list has it: `--chat` only for one of the bot's chats that takes
 *  mail; any doubt (an unread list included) says it can't, and never falls back to the Home Chat. */
function checkedChat(rows: readonly BotChatRow[] | null, chatId: string): BotMentionChat {
  if (!rows) {
    return { refused: 'unverifiable' }
  }
  const row = rows.find((entry) => entry.id === chatId)
  if (!row) {
    return { refused: 'not-its-chat' }
  }
  if (row.self) {
    return { refused: 'self' }
  }
  return row.closed ? { refused: row.reason ?? 'unverifiable' } : { id: row.id, title: row.title }
}

export type ResolvedWorkspaceMentionTarget = {
  id: string
  repoId: string
  path: string
  branch?: string
  displayName: string
}

export function createBotSessionMentions(deps: {
  botById: (botId: string) => Bot | undefined
  botChats?: (bot: Bot, sessionId: string) => Promise<readonly BotChatRow[]>
  pairedBotRosters?: (servers: ReadonlySet<string>) => Promise<readonly KnownPairedBotRoster[]>
  /** A paired computer's name while it is connected; null otherwise. */
  clientName?: (installationId: string) => string | null
  repos?: () => readonly Repo[]
  folderWorkspaces?: () => readonly FolderWorkspace[]
  resolveWorktree?: (worktreeId: string) => Promise<ResolvedWorkspaceMentionTarget | null>
  serverName?: (environmentId: string) => Promise<string | null> | string | null
}): (sessionId: string, message: AgentJournalMessageItem) => Promise<string | null> {
  const serverBotLines = async (words: string) => {
    const picks = mentionedServerBots(words)
    if (picks.length === 0 || !deps.pairedBotRosters) {
      return []
    }
    const rosters = await deps
      .pairedBotRosters(new Set(picks.map((pick) => pick.server)))
      .catch(() => [])
    return picks.flatMap((pick) => {
      const roster = rosters.find((entry) => entry.environmentId === pick.server)
      if (!roster) {
        return []
      }
      const listed = roster.bots?.find((bot) => bot.id === pick.id)
      if (roster.bots && !listed) {
        return []
      }
      return [
        {
          id: pick.id,
          name: listed?.name ?? pick.name,
          purpose: listed?.specialty ?? null,
          server: roster.server
        }
      ]
    })
  }

  const resolveWorkspaceEntries = async (words: string): Promise<BotWorkspaceContextEntry[]> => {
    const rawTokens = workspaceMentionTokens(words)
    if (rawTokens.length === 0) {
      return []
    }
    const seen = new Set<string>()
    const tokens: WorkspaceMention[] = []
    for (const token of rawTokens) {
      const key =
        token.kind === 'new-worktree'
          ? `${token.kind}\0${token.repoId ?? ''}\0${token.server ?? ''}`
          : `${token.kind}\0${token.id}\0${token.server ?? ''}`
      if (!seen.has(key)) {
        seen.add(key)
        tokens.push(token)
      }
    }
    const repos = deps.repos?.() ?? []
    const repoById = new Map(repos.map((repo) => [repo.id, repo]))
    const folders = deps.folderWorkspaces?.() ?? []
    const folderById = new Map(folders.map((folder) => [folder.id, folder]))
    const serverInfo = async (serverId: string | undefined) => {
      if (!serverId) {
        return undefined
      }
      const resolvedName = deps.serverName
        ? await Promise.resolve(deps.serverName(serverId)).catch(() => null)
        : null
      return { id: serverId, name: resolvedName ?? serverId }
    }

    return Promise.all(
      tokens.map(async (token): Promise<BotWorkspaceContextEntry> => {
        const server = await serverInfo(token.server)
        switch (token.kind) {
          case 'repo': {
            if (token.server) {
              return { kind: 'repo', id: token.id, name: token.name, server }
            }
            const repo = repoById.get(token.id)
            if (!repo) {
              return { kind: 'repo', id: token.id, name: token.name, notFound: true }
            }
            return {
              kind: 'repo',
              id: repo.id,
              name: repo.displayName,
              path: repo.path,
              ...(isFolderRepo(repo) ? { isFolder: true } : {})
            }
          }
          case 'worktree': {
            if (token.server) {
              const parsed = splitWorktreeIdForFilesystem(token.id)
              return {
                kind: 'worktree',
                id: token.id,
                name: token.name,
                ...(parsed?.repoId ? { repoId: parsed.repoId } : {}),
                ...(parsed?.worktreePath ? { path: parsed.worktreePath } : {}),
                server
              }
            }
            const resolved = deps.resolveWorktree
              ? await withTimeout(
                  deps.resolveWorktree(token.id).catch(() => null),
                  WORKSPACE_LOOKUP_TIMEOUT_MS,
                  null
                )
              : null
            if (!resolved) {
              return { kind: 'worktree', id: token.id, name: token.name, notFound: true }
            }
            const repo = repoById.get(resolved.repoId)
            return {
              kind: 'worktree',
              id: resolved.id,
              name: resolved.displayName || token.name,
              ...(resolved.branch ? { branch: resolved.branch } : {}),
              repoId: resolved.repoId,
              ...(repo ? { repoName: repo.displayName } : {}),
              path: resolved.path
            }
          }
          case 'folder': {
            if (token.server) {
              return { kind: 'folder', id: token.id, name: token.name, server }
            }
            const folder = folderById.get(token.id)
            if (!folder || folder.isArchived) {
              return { kind: 'folder', id: token.id, name: token.name, notFound: true }
            }
            return {
              kind: 'folder',
              id: folder.id,
              name: folder.name,
              path: folder.folderPath
            }
          }
          case 'new-worktree': {
            if (!token.repoId) {
              return {
                kind: 'new-worktree',
                name: token.name,
                ...(server ? { server } : {})
              }
            }
            if (token.server) {
              return {
                kind: 'new-worktree',
                repoId: token.repoId,
                name: token.name,
                server
              }
            }
            const repo = repoById.get(token.repoId)
            if (!repo) {
              return {
                kind: 'new-worktree',
                repoId: token.repoId,
                name: token.name,
                notFound: true
              }
            }
            return {
              kind: 'new-worktree',
              repoId: repo.id,
              name: repo.displayName,
              path: repo.path
            }
          }
        }
      })
    )
  }

  return async (sessionId, message) => {
    const words = stripQuotedMessageSpans(messageWords(message), message.quoted)
    const tokens = botMentionTokens(words)
    const localBots = tokens.some((token) => !token.server && !token.client)
      ? tokens.flatMap((token) => {
          if (token.server || token.client) {
            return []
          }
          const bot = deps.botById(token.id)
          return bot ? [bot] : []
        })
      : []
    const named = localBots.length > 0 ? mentionedBots(words, localBots) : []
    const remote = serverBotLines(words)
    const workspaceEntries = resolveWorkspaceEntries(words)
    const chatsOf = new Map<string, Promise<readonly BotChatRow[] | null>>()
    const readChats = (bot: Bot) => {
      let read = chatsOf.get(bot.id)
      if (!read) {
        read = (deps.botChats?.(bot, sessionId) ?? Promise.resolve(null)).catch(() => null)
        chatsOf.set(bot.id, read)
      }
      return read
    }
    const botContext = botMentionContext([
      ...(await Promise.all(
        named.map(async ({ bot, chatId }) => {
          const [soul, chat] = await Promise.all([
            localBotHomeFilesystem.readText(join(botHomeFolder(bot), 'SOUL.md')),
            chatId === null ? undefined : readChats(bot).then((rows) => checkedChat(rows, chatId))
          ])
          return {
            id: bot.id,
            name: bot.name,
            purpose: soulSpecialty(soul),
            ...(chat ? { chat } : {})
          }
        })
      )),
      ...(await remote),
      ...mentionedClientBots(words).map((pick) => ({
        id: pick.id,
        name: pick.name,
        purpose: null,
        client: {
          installationId: pick.client,
          name: deps.clientName?.(pick.client) ?? null
        }
      }))
    ])
    const workspaceContext = botWorkspaceMentionContext(await workspaceEntries)
    const parts = [botContext, workspaceContext].filter((part): part is string => Boolean(part))
    return parts.length > 0 ? parts.join('\n\n') : null
  }
}

export function createWiredBotSessionMentions(
  botById: (botId: string) => Bot | undefined,
  deps: {
    store: () => {
      getRepos: () => readonly Repo[]
      getFolderWorkspaces?: () => readonly FolderWorkspace[]
    }
    botChats?: (bot: Bot, sessionId: string) => Promise<readonly BotChatRow[]>
    pairedBotRosters?: (servers: ReadonlySet<string>) => Promise<readonly KnownPairedBotRoster[]>
    clientName?: (installationId: string) => string | null
    resolveWorktree?: (worktreeId: string) => Promise<ResolvedWorkspaceMentionTarget | null>
    serverName?: (environmentId: string) => Promise<string | null> | string | null
  }
): (sessionId: string, message: AgentJournalMessageItem) => Promise<string | null> {
  return createBotSessionMentions({
    botById,
    botChats: deps.botChats,
    pairedBotRosters: deps.pairedBotRosters,
    clientName: deps.clientName,
    repos: () => deps.store().getRepos(),
    folderWorkspaces: () => deps.store().getFolderWorkspaces?.() ?? [],
    resolveWorktree: deps.resolveWorktree,
    serverName: deps.serverName
  })
}
