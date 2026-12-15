import React from 'react'
import { FolderKanban, Layers, MessageSquare, Users } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { CustomBotViewMode } from '../../../../../shared/bots/custom-bot-groups'

type TabItem = {
  id: CustomBotViewMode
  label: string
  Icon: typeof Users
}

export function BotCustomGroupsBar({
  customGroups
}: {
  customGroups: {
    effectiveViewMode: CustomBotViewMode
    hasDepartments: boolean
    hasProjects: boolean
    hasRooms: boolean
    setViewMode: (mode: CustomBotViewMode) => void
  }
}): React.JSX.Element {
  const {
    effectiveViewMode: viewMode,
    hasDepartments,
    hasProjects,
    hasRooms,
    setViewMode: onChangeViewMode
  } = customGroups
  const t = useTranslate()
  const tabs: TabItem[] = [
    { id: 'all', label: t('bots.customGroups.tabs.all', 'All'), Icon: Users }
  ]
  if (hasDepartments) {
    tabs.push({
      id: 'departments',
      label: t('bots.customGroups.tabs.departments', 'Departments'),
      Icon: Layers
    })
  }
  if (hasProjects) {
    tabs.push({
      id: 'projects',
      label: t('bots.customGroups.tabs.projects', 'Projects'),
      Icon: FolderKanban
    })
  }
  if (hasRooms) {
    tabs.push({
      id: 'rooms',
      label: t('bots.customGroups.tabs.rooms', 'Groups'),
      Icon: MessageSquare
    })
  }

  const gridClass =
    tabs.length === 1
      ? 'grid-cols-1'
      : tabs.length === 2
        ? 'grid-cols-2'
        : tabs.length === 3
          ? 'grid-cols-3'
          : 'grid-cols-4'

  const compact = tabs.length >= 3

  return (
    <div data-bot-custom-groups-bar="" className="flex w-full shrink-0 px-2 pb-1.5 pt-0.5">
      <div
        role="tablist"
        aria-label={t('bots.customGroups.tabs.label', 'Bot group views')}
        className={cn('grid w-full rounded-md bg-muted/55 p-0.5', gridClass)}
      >
        {tabs.map(({ id, label, Icon }) => {
          const active = viewMode === id
          return (
            <button
              key={id}
              type="button"
              role="tab"
              title={label}
              aria-selected={active}
              onClick={() => onChangeViewMode(id)}
              className={cn(
                'flex h-6 w-full items-center justify-center rounded-[5px] text-center text-[11px] font-medium transition-colors',
                compact ? 'gap-0.5 px-1' : 'gap-1 px-2',
                active
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Icon className="size-3 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
