import { AppWindow, CircleX, FolderTree, List, Pin, Tag, Tags } from 'lucide-react'
import type React from 'react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { PRGroupKey } from '../../../../../../shared/workspace-view/workspace-pr-groups'
import type { SidebarHeaderIcon } from '../../../../../../shared/sidebar-list/row-types'
import {
  OTHER_WINDOWS_GROUP_KEY,
  PINNED_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'
import {
  ConductorDoneIcon,
  ConductorProgressIcon,
  ConductorReviewIcon
} from '../../workspace-status/presentation/workspace-status-icons'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'

const PR_GROUP_META: Record<
  PRGroupKey,
  {
    label: string
    icon: React.ComponentType<{ className?: string }>
    tone: string
  }
> = {
  done: {
    get label() {
      return translate('auto.components.sidebar.worktree.list.groups.5076efc3d2', 'Done')
    },
    icon: ConductorDoneIcon,
    tone: 'text-workspace-status-done'
  },
  'in-review': {
    get label() {
      return translate('auto.components.sidebar.worktree.list.groups.6798dc7c94', 'In review')
    },
    icon: ConductorReviewIcon,
    tone: 'text-workspace-status-review'
  },
  'in-progress': {
    get label() {
      return translate('auto.components.sidebar.worktree.list.groups.7c2f009786', 'In progress')
    },
    icon: ConductorProgressIcon,
    tone: 'text-workspace-status-progress'
  },
  closed: {
    get label() {
      return translate('auto.components.sidebar.worktree.list.groups.682ed5d551', 'Closed')
    },
    icon: CircleX,
    tone: 'text-zinc-600 dark:text-zinc-300'
  }
}

const PROJECT_GROUP_META = {
  tone: 'text-foreground',
  icon: FolderTree
} as const

const PINNED_GROUP_META = {
  get label() {
    return translate('auto.components.sidebar.worktree.list.groups.4aeefc5996', 'Pinned')
  },
  tone: 'text-foreground',
  icon: Pin
} as const

const ALL_GROUP_META = {
  get label() {
    return translate('auto.components.sidebar.worktree.list.groups.0ed04075b8', 'All')
  },
  tone: 'text-foreground',
  icon: List
} as const

const OTHER_WINDOWS_GROUP_META = {
  get label() {
    return translate('sidebar.windowMarker.inOtherWindows', 'In other windows')
  },
  tone: 'text-muted-foreground',
  icon: AppWindow
} as const

const TAG_GROUP_META = {
  tone: 'text-foreground',
  icon: Tag
} as const

const UNTAGGED_GROUP_META = {
  get label() {
    return translate('auto.components.sidebar.worktree.list.groups.untagged', 'Untagged')
  },
  tone: 'text-muted-foreground',
  icon: Tags
} as const

type SidebarHeaderVisual = {
  icon: React.ComponentType<{ className?: string }>
  tone: string
  /** Set for headers the builder leaves unnamed: Pinned, All, Untagged and the PR lanes. */
  label?: string
}

/** What the window draws for a header's icon key; read at paint so labels follow the locale. */
export function getSidebarHeaderVisual(
  icon: SidebarHeaderIcon,
  workspaceStatuses: readonly WorkspaceStatusDefinition[],
  t?: Translate
): SidebarHeaderVisual {
  switch (icon.kind) {
    case 'pinned':
      return PINNED_GROUP_META
    case 'all':
      return ALL_GROUP_META
    case 'other-windows':
      return OTHER_WINDOWS_GROUP_META
    case 'project':
      return PROJECT_GROUP_META
    case 'pr-status':
      return PR_GROUP_META[icon.prGroup]
    case 'tag':
      return TAG_GROUP_META
    case 'untagged':
      return UNTAGGED_GROUP_META
    case 'workspace-status': {
      const { icon: statusIcon, tone } = getWorkspaceStatusVisualMeta(
        workspaceStatuses.find((status) => status.id === icon.status) ?? icon.status,
        t
      )
      return { icon: statusIcon, tone }
    }
  }
}

export function canCollapseSectionHeader(
  row: {
    readonly count: number
    readonly key: string
    readonly repo?: unknown
    readonly projectGroup?: unknown
  },
  hasWorkspaceStatus: boolean
): boolean {
  return (
    row.count > 0 &&
    (Boolean(row.repo) ||
      Boolean(row.projectGroup) ||
      hasWorkspaceStatus ||
      row.key === PINNED_GROUP_KEY ||
      row.key === OTHER_WINDOWS_GROUP_KEY)
  )
}
