import { useId, useRef } from 'react'
import { ClipboardCopy, FolderOpen, Info, MoreHorizontal, Share2, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DiscoveredSkill, SkillProvider } from '#shared/skills/discovery/skills'
import { shownSkillUpdatedAt, sourceKindLabel } from '../presentation/skill-display-labels'
import {
  SkillRowContextActions,
  SkillRowDropdownActions,
  type SkillRowAction
} from './SkillRowActions'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const providerLabels: Record<SkillProvider, string> = {
  codex: 'Codex',
  claude: 'Claude',
  'agent-skills': 'Agent Skills'
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric'
}

function formatUpdatedAt(
  value: number | null,
  t: Translate = translate,
  intlLocale?: string
): string {
  const shown = shownSkillUpdatedAt(value)
  return shown
    ? uiDateTimeFormat(DATE_OPTIONS, intlLocale).format(new Date(shown))
    : t('auto.components.skills.SkillRow.updatedUnknown', 'No date')
}

export function SkillRow({
  skill,
  index,
  setSize,
  selectionMode,
  selected,
  selectable,
  shareable,
  deletable,
  deleteDisabledReason,
  disabledLabel,
  disabledReason,
  focusable,
  onOpenDetail,
  onSelectionChange,
  onShare,
  onDelete,
  onReveal,
  ownerHostId,
  onFocus,
  onKeyDown
}: {
  skill: DiscoveredSkill
  index: number
  /** All listed skills: long lists mount only part of them. */
  setSize: number
  selectionMode: boolean
  selected: boolean
  selectable: boolean
  shareable: boolean
  deletable: boolean
  /** Shown on the `Delete…` item itself, so it reads outside selection mode too. */
  deleteDisabledReason: string | null
  /** Use mode-specific copy for delete versus share ineligibility. */
  disabledLabel: string
  /** Show only row-specific causes; page-wide restrictions belong above the list. */
  disabledReason: string | null
  focusable: boolean
  onOpenDetail: (skill: DiscoveredSkill) => void
  onSelectionChange: (index: number, selected: boolean, range: boolean) => void
  onShare: (skill: DiscoveredSkill) => void
  onDelete: (skill: DiscoveredSkill) => void
  onReveal: (skill: DiscoveredSkill) => Promise<void>
  /** Host the skill file lives on. */
  ownerHostId: ExecutionHostId
  onFocus: (skillId: string) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>, index: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const reasonId = useId()
  // Capture the pointer modifier because Radix’s checkbox callback provides no event.
  const rangeRef = useRef(false)
  const selectionBlocked = selectionMode && !selectable
  const showReason = selectionBlocked && disabledReason !== null

  const copyPath = (): Promise<boolean> =>
    copyPathText(
      formatClipboardFilePath(skill.skillFilePath, ownerHostId),
      t('auto.components.skills.SkillRow.pathCopied', 'Path copied')
    )

  const actions: SkillRowAction[] = [
    {
      key: 'details',
      label: t('auto.components.skills.SkillRow.viewDetails', 'View details'),
      icon: <Info />,
      onSelect: () => onOpenDetail(skill)
    },
    {
      key: 'share',
      label: t('auto.components.skills.SkillCard.d25a1b8ae6', 'Share skill'),
      icon: <Share2 />,
      disabled: !shareable,
      onSelect: () => onShare(skill)
    },
    {
      key: 'reveal',
      label: t('auto.components.skills.SkillsPage.dc4c3328ee', 'Reveal file'),
      icon: <FolderOpen />,
      onSelect: () => void onReveal(skill)
    },
    {
      key: 'copy-path',
      label: t('auto.components.skills.SkillRow.copyPath', 'Copy path'),
      icon: <ClipboardCopy />,
      onSelect: () => void copyPath()
    },
    {
      key: 'delete',
      label: t('auto.components.skills.SkillRow.deleteSkill', 'Delete…'),
      icon: <Trash2 />,
      disabled: !deletable,
      destructive: true,
      ...(deleteDisabledReason ? { disabledReason: deleteDisabledReason } : {}),
      onSelect: () => onDelete(skill)
    }
  ]

  const activate = (range = false): void => {
    if (selectionMode) {
      if (!selectionBlocked) {
        onSelectionChange(index, !selected, range)
      }
      return
    }
    onOpenDetail(skill)
  }

  const consumeCheckboxRange = (): boolean => {
    const range = rangeRef.current
    rangeRef.current = false
    return range
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="option"
          aria-setsize={setSize}
          aria-posinset={index + 1}
          aria-selected={selectionMode ? selected : false}
          aria-describedby={showReason ? reasonId : undefined}
          tabIndex={focusable ? 0 : -1}
          data-skill-row={skill.id}
          onFocus={() => onFocus(skill.id)}
          onClick={(event) => {
            rangeRef.current = false
            activate(event.shiftKey)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              rangeRef.current = false
              activate(event.shiftKey)
              return
            }
            // Keys from the open actions menu bubble here through its portal.
            if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
              onKeyDown(event, index)
            }
          }}
          className={cn(
            'group flex w-full cursor-pointer items-start gap-3 rail-page-row-gutter py-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            index < setSize - 1 && 'border-b border-border/50',
            selected && 'bg-accent',
            selectionBlocked && 'opacity-60'
          )}
        >
          {selectionMode ? (
            <span
              className="mt-0.5 flex shrink-0 items-center"
              onPointerDownCapture={(event) => {
                rangeRef.current = event.shiftKey
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <Checkbox
                checked={selected}
                disabled={selectionBlocked}
                aria-describedby={showReason ? reasonId : undefined}
                aria-label={t('auto.components.skills.SkillCard.01c5a16e01', 'Select {{value0}}', {
                  value0: skill.name
                })}
                onCheckedChange={(value) =>
                  onSelectionChange(index, value === true, consumeCheckboxRange())
                }
              />
            </span>
          ) : null}
          {/* Reserve a metadata column so descriptions truncate before metadata rather than at the window edge. */}
          <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 truncate text-sm font-medium" data-skill-name>
                {skill.name}
              </span>
              {!skill.installed ? (
                <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                  {t('auto.components.skills.SkillsPage.35b9a724a0', 'Available')}
                </Badge>
              ) : null}
              {showReason ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {disabledLabel}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {disabledReason}
                  </TooltipContent>
                </Tooltip>
              ) : null}
            </div>
            <span className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
              <span>{sourceKindLabel(skill.sourceKind, t)}</span>
              <span className="hidden sm:inline" aria-hidden>
                ·
              </span>
              <span className="hidden sm:inline">
                {skill.providers.map((provider) => providerLabels[provider]).join(', ')}
              </span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                {formatUpdatedAt(skill.updatedAt, t, intlLocale)}
              </span>
            </span>
            <p className="col-start-1 min-w-0 truncate text-xs leading-5 text-muted-foreground">
              {skill.description ??
                t('auto.components.skills.SkillsPage.9963dff6d3', 'No description found.')}
            </p>
            {showReason ? (
              <span id={reasonId} className="sr-only">
                {disabledReason}
              </span>
            ) : null}
          </div>
          <div
            className="shrink-0 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto has-[[data-state=open]]:opacity-100 has-[[data-state=open]]:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto"
            onClick={(event) => event.stopPropagation()}
            // The row would open the details on top of the menu.
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation()
              }
            }}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  // Why: transparent in other rows, where it must not be a Tab stop.
                  tabIndex={focusable ? 0 : -1}
                  aria-label={t(
                    'auto.components.skills.SkillRow.skillActions',
                    'Actions for {{value0}}',
                    { value0: skill.name }
                  )}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <SkillRowDropdownActions actions={actions} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <SkillRowContextActions actions={actions} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
