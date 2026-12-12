import { useMemo, useState } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../../src/shared/execution-host/execution-host'
import { folderIdOfSelector } from '../../../../../../src/shared/workspace/identity/workspace-scope'
import {
  folderWorkspaceMentionToken,
  lastMentionedRepoRef,
  newWorktreeMentionToken,
  repoMentionToken,
  worktreeMentionToken
} from '../../../../../../src/shared/bots/bot-workspace-mention-context'
import {
  rankWorkspacePickerRepos,
  rankWorkspacePickerWorktrees,
  type WorkspacePickerRepoItem,
  type WorkspacePickerWorktreeItem
} from '../../../../../../src/shared/bots/bot-workspace-picker-search'
import {
  matchWorkspaceCommandTrigger,
  type WorkspaceCommandTrigger
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-workspace-commands'
import { useHostBotsEntry } from '../../../../bots/host-bot-store'
import {
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT,
  relayedHostRepoCatalogQuery
} from '../../../../host-screen/catalog/host-list-queries'
import { useHostQuery } from '../../../../query/host-query'
import { useMobileBotCardHost } from '../../transcript/bot-cards/mobile-bot-card-host'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import type { ComposerMenuRow, WorkspaceMenuRow } from './MobileNativeChatComposerMenu'
import { MENU_ROWS_PER_GROUP } from './mobile-native-chat-composer-menu'

export function applyWorkspaceMenuRowPick(input: {
  row: WorkspaceMenuRow
  trigger: WorkspaceCommandTrigger
  pickRow: ReturnType<typeof useMobileNativeChatWorkspacePicker>['pick']
  value: string
  cursor: number
  setDraft: (next: string) => void
  placeCaret: (at: number) => void
}): void {
  const picked = input.pickRow(input.row, input.trigger)
  if (picked?.token && picked.from !== undefined) {
    const nextBefore = `${input.value.slice(0, picked.from)}${picked.token} `
    input.setDraft(nextBefore + input.value.slice(input.cursor).replace(/^ /, ''))
    input.placeCaret(nextBefore.length)
  }
}

export function useMobileNativeChatWorkspacePicker(
  beforeCaret: string,
  draft: string,
  enabled: boolean
): {
  enabled: boolean
  trigger: WorkspaceCommandTrigger | null
  rows: (trigger: WorkspaceCommandTrigger) => ComposerMenuRow[]
  pick: (
    row: Extract<
      ComposerMenuRow,
      | { kind: 'workspace-repo' }
      | { kind: 'workspace-worktree' }
      | { kind: 'workspace-new-worktree' }
      | { kind: 'workspace-scope-toggle' }
      | { kind: 'workspace-empty' }
    >,
    trigger: WorkspaceCommandTrigger
  ) => { token?: string; from?: number } | null
} {
  const isBotChat = useMobileNativeChatBotAnswers()
  const host = useMobileBotCardHost()
  const pickerEnabled = enabled && isBotChat && host !== null
  const trigger = useMemo(
    () => (pickerEnabled ? matchWorkspaceCommandTrigger(beforeCaret) : null),
    [beforeCaret, pickerEnabled]
  )
  const [showAllReposForKey, setShowAllReposForKey] = useState<string | null>(null)
  const showAllRepos = trigger !== null && showAllReposForKey === trigger.triggerKey

  const hostId = host?.hostKey ?? ''
  const client = host?.client ?? null
  const active = pickerEnabled && trigger !== null
  const parsedExec = host?.executionHost ? parseExecutionHostId(host.executionHost)?.id : undefined
  const target = useMemo(() => (parsedExec ? { exec: parsedExec } : HOST_LIST_TARGET), [parsedExec])

  const repoCatalog = useHostQuery(
    parsedExec ? relayedHostRepoCatalogQuery : hostRepoCatalogQuery,
    { hostId, client },
    target,
    NO_HOST_LIST_INPUT,
    { enabled: active, subscribed: pickerEnabled }
  )
  const worktreeCatalog = useHostQuery(
    hostWorktreeCatalogQuery,
    { hostId, client },
    target,
    NO_HOST_LIST_INPUT,
    { enabled: active, subscribed: pickerEnabled }
  )
  const hostBots = useHostBotsEntry(pickerEnabled ? hostId : null)?.bots ?? null
  const botHomeIds = useMemo(
    () => new Set((hostBots ?? []).map((bot) => bot.folderWorkspaceId)),
    [hostBots]
  )

  const repos = useMemo<WorkspacePickerRepoItem[]>(() => {
    const raw = repoCatalog.data?.catalog ?? []
    return raw.map((repo) => ({
      id: repo.id,
      displayName: repo.displayName,
      path: repo.path ?? '',
      kind: 'git',
      hostId: getRepoExecutionHostId(repo)
    }))
  }, [repoCatalog.data?.catalog])

  const repoNameById = useMemo(
    () => new Map(repos.map((repo) => [repo.id, repo.displayName])),
    [repos]
  )

  const worktrees = useMemo<WorkspacePickerWorktreeItem[]>(() => {
    const raw = worktreeCatalog.data?.worktrees ?? []
    const items: WorkspacePickerWorktreeItem[] = []
    for (const wt of raw) {
      if (wt.isArchived) {
        continue
      }
      const isFolder = wt.workspaceKind === 'folder-workspace'
      const folderId = isFolder ? (folderIdOfSelector(wt.worktreeId) ?? wt.worktreeId) : null
      if (folderId !== null && botHomeIds.has(folderId)) {
        continue
      }
      items.push({
        id: folderId ?? wt.worktreeId,
        repoId: wt.repoId,
        repoName: isFolder ? '' : wt.repo || repoNameById.get(wt.repoId) || '',
        displayName: wt.displayName,
        branch: wt.branch || wt.displayName,
        path: wt.path,
        isMainWorktree: wt.isMainWorktree,
        hostId: wt.hostId ?? LOCAL_EXECUTION_HOST_ID,
        ...(isFolder ? { isFolderWorkspace: true } : {})
      })
    }
    return items
  }, [botHomeIds, repoNameById, worktreeCatalog.data?.worktrees])

  const rows = (activeTrigger: WorkspaceCommandTrigger): ComposerMenuRow[] => {
    if (activeTrigger.command === 'repo') {
      const ranked = rankWorkspacePickerRepos(repos, activeTrigger.query).slice(
        0,
        MENU_ROWS_PER_GROUP
      )
      if (ranked.length === 0) {
        return [
          {
            kind: 'workspace-empty',
            id: 'workspace-empty-repo',
            command: 'repo',
            loading: repoCatalog.isLoading
          }
        ]
      }
      return ranked.map((repo) => ({
        kind: 'workspace-repo' as const,
        id: `workspace-repo:${repo.id}`,
        repo
      }))
    }
    const scopedRef = lastMentionedRepoRef(draft.slice(0, activeTrigger.from))
    const scopedRepo = scopedRef
      ? (repos.find((repo) => repo.id === scopedRef.repoId) ?? null)
      : null
    const ranked = rankWorkspacePickerWorktrees(worktrees, activeTrigger.query, {
      scopedRepoId: scopedRepo?.id ?? null,
      showAllRepos
    }).slice(0, MENU_ROWS_PER_GROUP)
    const out: ComposerMenuRow[] = []
    if (scopedRepo) {
      out.push({
        kind: 'workspace-scope-toggle',
        id: 'workspace-scope-toggle',
        repoName: scopedRepo.displayName,
        showAllRepos
      })
    }
    for (const worktree of ranked) {
      out.push({
        kind: 'workspace-worktree',
        id: `workspace-worktree:${worktree.id}`,
        worktree,
        showRepoLabel: !scopedRepo || showAllRepos
      })
    }
    if (ranked.length === 0) {
      out.push({
        kind: 'workspace-empty',
        id: 'workspace-empty-worktree',
        command: 'worktree',
        loading: worktreeCatalog.isLoading
      })
    }
    const q = activeTrigger.query.trim().toLowerCase()
    if (!q || 'create new worktree'.includes(q)) {
      out.push({
        kind: 'workspace-new-worktree',
        id: `workspace-new-worktree:${scopedRepo && !showAllRepos ? scopedRepo.id : 'auto'}`,
        ...(scopedRepo && !showAllRepos ? { repo: scopedRepo } : {})
      })
    }
    return out
  }

  const pick = (
    row: Extract<
      ComposerMenuRow,
      | { kind: 'workspace-repo' }
      | { kind: 'workspace-worktree' }
      | { kind: 'workspace-new-worktree' }
      | { kind: 'workspace-scope-toggle' }
      | { kind: 'workspace-empty' }
    >,
    activeTrigger: WorkspaceCommandTrigger
  ): { token?: string; from?: number } | null => {
    if (row.kind === 'workspace-scope-toggle') {
      setShowAllReposForKey((current) =>
        current === activeTrigger.triggerKey ? null : activeTrigger.triggerKey
      )
      return null
    }
    if (row.kind === 'workspace-empty') {
      return null
    }
    if (row.kind === 'workspace-repo') {
      return { token: repoMentionToken(row.repo, row.repo.server), from: activeTrigger.from }
    }
    if (row.kind === 'workspace-worktree') {
      const { worktree } = row
      const token = worktree.isFolderWorkspace
        ? folderWorkspaceMentionToken(
            { id: worktree.id, name: worktree.displayName },
            worktree.server
          )
        : worktreeMentionToken(
            { id: worktree.id, label: worktree.branch || worktree.displayName },
            worktree.server
          )
      return { token, from: activeTrigger.from }
    }
    return {
      token: newWorktreeMentionToken(row.repo, row.repo?.server),
      from: activeTrigger.from
    }
  }

  return { enabled: pickerEnabled, trigger, rows, pick }
}
