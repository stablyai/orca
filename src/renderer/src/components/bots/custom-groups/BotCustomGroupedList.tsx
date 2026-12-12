import React, { useMemo } from 'react'
import { ChevronDown, ChevronRight, FolderKanban, Layers, Pencil, Pin } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  buildGroupedBotSections,
  type CustomBotGroupsConfig,
  type CustomBotSectionKind,
  type GroupableBotEntryLike
} from '../../../../../shared/bots/custom-bot-groups'

function SectionIcon({ kind }: { kind: CustomBotSectionKind }): React.JSX.Element {
  if (kind === 'pinned') {
    return <Pin className="size-3 shrink-0 text-amber-500/90" />
  }
  if (kind === 'department') {
    return <Layers className="size-3 shrink-0 text-muted-foreground" />
  }
  return <FolderKanban className="size-3 shrink-0 text-muted-foreground" />
}

export function BotCustomGroupedList<TEntry extends GroupableBotEntryLike>({
  entries,
  config,
  viewMode,
  localCollapsedKeys,
  onToggleSection,
  onOpenManager,
  renderEntry
}: {
  entries: readonly TEntry[]
  config: CustomBotGroupsConfig
  viewMode: 'departments' | 'projects'
  localCollapsedKeys: ReadonlySet<string>
  onToggleSection: (sectionKey: string, groupId?: string) => void
  onOpenManager: (focus?: { tab: 'departments' | 'projects'; groupId?: string }) => void
  renderEntry: (entry: TEntry) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const sections = useMemo(
    () => buildGroupedBotSections(entries, config, viewMode, localCollapsedKeys),
    [entries, config, viewMode, localCollapsedKeys]
  )

  return (
    <div data-bot-custom-grouped-list="" className="flex flex-col gap-1">
      {sections.map((section) => {
        const editable = section.kind === 'department' || section.kind === 'project'
        const sectionTitle =
          section.kind === 'pinned'
            ? t('bots.customGroups.section.pinned', 'Pinned')
            : section.title
        const editLabel = t('bots.customGroups.section.edit', 'Edit {{name}}', {
          name: sectionTitle
        })
        return (
          <div key={section.key} className="flex flex-col">
            <div className="group/section-row flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent/55 hover:text-foreground">
              <button
                type="button"
                aria-expanded={!section.collapsed}
                onClick={() => onToggleSection(section.key, section.groupId)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {section.collapsed ? (
                  <ChevronRight className="size-3 shrink-0" />
                ) : (
                  <ChevronDown className="size-3 shrink-0" />
                )}
                <SectionIcon kind={section.kind} />
                <span className="truncate">{sectionTitle}</span>
                <span className="shrink-0 rounded bg-muted/70 px-1 py-0 text-[10px] tabular-nums text-muted-foreground">
                  {section.entries.length}
                </span>
              </button>
              {editable && section.groupId ? (
                <button
                  type="button"
                  title={editLabel}
                  aria-label={editLabel}
                  onClick={() =>
                    onOpenManager({
                      tab: section.kind === 'department' ? 'departments' : 'projects',
                      groupId: section.groupId
                    })
                  }
                  className={cn(
                    'flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground',
                    'group-hover/section-row:opacity-100 focus-visible:opacity-100'
                  )}
                >
                  <Pencil className="size-2.5" />
                </button>
              ) : null}
            </div>

            {!section.collapsed ? (
              <div className="flex flex-col pl-1">
                {section.note ? (
                  <div className="truncate px-3 pb-1 text-[10px] text-muted-foreground/80">
                    {section.note}
                  </div>
                ) : null}
                {section.entries.length === 0 ? (
                  <div className="px-3 py-1 text-[11px] text-muted-foreground/70">
                    {t('bots.customGroups.section.empty', 'No members')}
                  </div>
                ) : (
                  section.entries.map((entry) => (
                    <div key={`${section.key}::${entry.id}`}>{renderEntry(entry)}</div>
                  ))
                )}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
