import { useCallback } from 'react'
import {
  Bot,
  Check,
  CircleDot,
  Folder,
  GitBranch,
  GitPullRequest,
  Radio,
  StickyNote
} from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { WorktreeCardProperty } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { TASK_WORKTREE_CARD_PROPERTIES } from '../../../../../../shared/worktree/row-display/card-properties'
import { noteCardDisplayInteraction } from './worktree-card-style-telemetry'
import type { WorktreeCardIdentityScope } from './worktree-card-identity-scope'

type DisplayTileConfig = {
  id: string
  label: string
  icon: typeof Bot
  properties: readonly WorktreeCardProperty[]
}

/** 2-column live toggle grid for what elements appear on sidebar workspace cards. */
export function WorktreeCardDisplayTiles({
  identityScope,
  disabled = false
}: {
  identityScope: WorktreeCardIdentityScope
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const cardProperties = useAppStoreKey('worktreeCardProperties')

  const toggleProperties = useCallback(
    (properties: readonly WorktreeCardProperty[], currentlyOn: boolean) => {
      if (disabled) {
        return
      }
      noteCardDisplayInteraction()
      const current = useAppStore.getState().worktreeCardProperties
      const next = currentlyOn
        ? current.filter((candidate) => !properties.includes(candidate))
        : [...current, ...properties.filter((prop) => !current.includes(prop))]
      useAppStore.getState().setWorktreeCardProperties(next)
    },
    [disabled]
  )

  const folderOnly = identityScope === 'folder'
  const identityLabel = folderOnly
    ? t('sidebar.worktreeCardsIntroNotice.elements.folderPath', 'Folder path')
    : identityScope === 'both'
      ? t('sidebar.worktreeCardsIntroNotice.elements.branchOrPath', 'Branch / path')
      : t('sidebar.worktreeCardsIntroNotice.elements.branch', 'Branch')

  const tiles: DisplayTileConfig[] = folderOnly
    ? [
        {
          id: 'agents',
          label: t('sidebar.worktreeCardsIntroNotice.elements.agents', 'Agent statuses'),
          icon: Bot,
          properties: ['inline-agents']
        },
        {
          id: 'identity',
          label: identityLabel,
          icon: Folder,
          properties: ['branch']
        },
        {
          id: 'ports',
          label: t('sidebar.worktreeCardsIntroNotice.elements.ports', 'Ports'),
          icon: Radio,
          properties: ['ports']
        },
        {
          id: 'notes',
          label: t('sidebar.worktreeCardsIntroNotice.elements.notes', 'Notes'),
          icon: StickyNote,
          properties: ['comment']
        }
      ]
    : [
        {
          id: 'agents',
          label: t('sidebar.worktreeCardsIntroNotice.elements.agents', 'Agent statuses'),
          icon: Bot,
          properties: ['inline-agents']
        },
        {
          id: 'pr',
          label: t('sidebar.worktreeCardsIntroNotice.elements.pr', 'PR / MR'),
          icon: GitPullRequest,
          properties: ['pr']
        },
        {
          id: 'identity',
          label: identityLabel,
          icon: GitBranch,
          properties: ['branch']
        },
        {
          id: 'issues',
          label: t('sidebar.worktreeCardsIntroNotice.elements.issues', 'Issues'),
          icon: CircleDot,
          properties: TASK_WORKTREE_CARD_PROPERTIES
        },
        {
          id: 'ports',
          label: t('sidebar.worktreeCardsIntroNotice.elements.ports', 'Ports'),
          icon: Radio,
          properties: ['ports']
        },
        {
          id: 'notes',
          label: t('sidebar.worktreeCardsIntroNotice.elements.notes', 'Notes'),
          icon: StickyNote,
          properties: ['comment']
        }
      ]

  return (
    <div className="mt-3">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground dark:text-foreground/75">
        {t('sidebar.worktreeCardsIntroNotice.showOnCards', 'Show on cards')}
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        {tiles.map((tile) => {
          const Icon = tile.icon
          const checked = tile.properties.some((prop) => cardProperties.includes(prop))
          return (
            <button
              key={tile.id}
              type="button"
              data-card-display-tile={tile.id}
              aria-pressed={checked}
              disabled={disabled}
              onClick={() => toggleProperties(tile.properties, checked)}
              className={cn(
                'flex h-[30px] min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-[7.5px] border px-2 text-left text-xs font-medium outline-none transition-[background-color,border-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-popover disabled:cursor-default disabled:opacity-60 motion-reduce:transition-none',
                checked
                  ? 'border-foreground/[0.16] bg-foreground/[0.08] text-foreground dark:border-foreground/[0.32] dark:bg-foreground/[0.16]'
                  : 'border-foreground/[0.09] bg-transparent text-muted-foreground enabled:hover:bg-foreground/[0.04] enabled:hover:text-foreground dark:border-foreground/[0.14] dark:bg-black/20 dark:text-foreground/72 dark:enabled:hover:bg-foreground/[0.07] dark:enabled:hover:text-foreground'
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Icon
                  aria-hidden="true"
                  className={cn('size-3 shrink-0', checked ? 'opacity-95' : 'opacity-70')}
                />
                <span className="truncate">{tile.label}</span>
              </span>
              <Check
                aria-hidden="true"
                strokeWidth={2.5}
                className={cn(
                  'size-3 shrink-0 transition-[opacity,transform] duration-150 motion-reduce:transition-none',
                  checked ? 'scale-100 opacity-85' : 'scale-75 opacity-0'
                )}
              />
            </button>
          )
        })}
      </div>
    </div>
  )
}
