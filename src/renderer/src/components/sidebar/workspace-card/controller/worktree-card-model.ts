import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeLineageSource } from '../../../../../../shared/sidebar-list/worktree-lineage-range'
import type { LineageChildRef } from '../../../../../../shared/sidebar-list/row-types'
import type { DraggedWorktreeCopies } from '../../worktree-list/drag/dragged-worktree-copies'
import type React from 'react'

import type { BotWorkspaceTask } from '../../../../../../shared/bots/chat-tree/bot-chat-tree'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceStatus, Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WorktreeCardDisplaySettings } from '#shared/worktree/card-display-settings-types'

export type WorktreeRenameRequest = {
  worktreeId: string
  rowKey?: string
}

export type ActiveSurfaceVariant = 'primary' | 'secondary'

export type WorktreeCardProps = {
  worktree: Worktree
  repo: Repo | undefined
  isActive: boolean
  isCurrentWorktree?: boolean
  isActiveSurface?: boolean
  activeSurfaceVariant?: ActiveSurfaceVariant
  isMultiSelected?: boolean
  revealHighlight?: boolean
  revealHighlightTone?: 'default' | 'ai'
  selectedWorktrees?: readonly Worktree[]
  hideRepoBadge?: boolean
  /** The project header above shows its offline WSL mark, so the card leaves it out. */
  offlineMarkInHeader?: boolean
  hostContextLabel?: string
  pinnedFolderGroupName?: string
  /** Reuse the normal project badge for a nested child owned by another repo. */
  showProjectName?: boolean
  /** List-level flag: ungrouped list with 2+ projects shows the project name badge on line 2. */
  showProjectNameBadge?: boolean
  /** Project or folder group name in lists without project headers. */
  ungroupedProjectName?: string
  /** One Compact line whatever the card setting, the project as muted text at its end. */
  compactLine?: boolean
  /** A line under a bot: the bot's computer. A line on another paired server names that server. */
  lineOwnerHostId?: ExecutionHostId
  /** A line under a bot's chat: a muted note after its name, such as "handed over". */
  lineNote?: string
  /** A line under a bot's chat: its worker's task, which names it unless a person did. */
  lineTask?: BotWorkspaceTask
  inPinnedSection?: boolean
  activationRowKey?: string
  renameRowKey?: string
  contentIndent?: number
  flushSurface?: boolean
  lineageChildCount?: number
  lineageChildRefs?: readonly LineageChildRef[]
  lineageCollapsed?: boolean
  /** Workspaces nested under this one; the 2.0 card rolls up their latest time and, when collapsed, their exceptions. */
  lineageDescendantIdentities?: WorktreeLineageSource
  lineageChildren?: React.ReactNode
  lineageChildrenStyle?: React.CSSProperties
  onLineageToggle?: (event: React.MouseEvent<HTMLElement>) => void
  isLineageDropTarget?: boolean
  onActivate?: () => void
  onWorktreeCardClick?: () => void
  onImmediateActivate?: (worktreeId: string, rowKey: string | undefined) => void
  onSelectionGesture?: (event: React.MouseEvent<HTMLElement>, worktree: Worktree) => boolean
  onContextMenuSelect?: (
    event: React.MouseEvent<HTMLElement>,
    worktree: Worktree
  ) => readonly Worktree[]
  onAssignWorkspaceStatus?: (worktreeKeys: readonly string[], status: WorkspaceStatus) => void
  onCardDragStart?: (
    event: React.DragEvent<HTMLDivElement>,
    worktreeId: string,
    draggedCopies: DraggedWorktreeCopies
  ) => void
  onCardDragEnd?: (event: React.DragEvent<HTMLDivElement>) => void
  nativeDragEnabled?: boolean
  affiliateListMode?: boolean
  statusPrDisplay?: WorktreeCardPrDisplay | null
  /** Non-null when this row is a nested marker pointing at another owning window. */
  windowMarkerLabel?: string | null
  windowMarkerOwnerKey?: string | null
}

type DefaultedWorktreeCardProp =
  | 'isActiveSurface'
  | 'activeSurfaceVariant'
  | 'isMultiSelected'
  | 'revealHighlight'
  | 'revealHighlightTone'
  | 'nativeDragEnabled'
  | 'inPinnedSection'
  | 'contentIndent'
  | 'flushSurface'
  | 'lineageChildCount'
  | 'lineageCollapsed'
  | 'isLineageDropTarget'
  | 'affiliateListMode'
  | 'statusPrDisplay'
  | 'compactLine'

export type ResolvedWorktreeCardProps = Omit<WorktreeCardProps, DefaultedWorktreeCardProp> & {
  isActiveSurface: boolean
  activeSurfaceVariant: ActiveSurfaceVariant
  isMultiSelected: boolean
  revealHighlight: boolean
  revealHighlightTone: 'default' | 'ai'
  nativeDragEnabled: boolean
  inPinnedSection: boolean
  contentIndent: number
  flushSurface: boolean
  lineageChildCount: number
  lineageCollapsed: boolean
  isLineageDropTarget: boolean
  affiliateListMode: boolean
  statusPrDisplay: WorktreeCardPrDisplay | null
  compactLine: boolean
}

export const EMPTY_WORKSPACE_PORTS = []

export function projectNamePlacement(
  settings: WorktreeCardDisplaySettings | null
): 'hidden' | 'badge' | 'title' {
  if (settings?.worktreeCardProjectName === false) {
    return 'hidden'
  }
  return settings?.worktreeCardProjectNameInTitle === true ? 'title' : 'badge'
}

export function shouldBeginWorktreeRename(
  request: WorktreeRenameRequest | null,
  worktreeId: string,
  rowKey: string | undefined
): boolean {
  return (
    request?.worktreeId === worktreeId &&
    (request.rowKey === undefined || request.rowKey === rowKey)
  )
}

export function formatSparseDirectoryPreview(
  directories: string[],
  t: Translate = translate
): string {
  const preview = directories.slice(0, 4).join(', ')
  return directories.length <= 4
    ? preview
    : t(
        'auto.components.sidebar.worktreeCardModel.sparsePreviewMore',
        '{{preview}}, +{{count}} more',
        { preview, count: directories.length - 4, defaultValue_one: '{{preview}}, +{{count}} more' }
      )
}

export function isWebClient(): boolean {
  return Boolean((window as unknown as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__)
}

export function getDirectoryName(folderPath: string): string {
  const normalized = folderPath.replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]+/)
  return parts.at(-1) || normalized || folderPath
}
