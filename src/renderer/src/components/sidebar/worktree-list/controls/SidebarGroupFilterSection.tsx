import { useMemo, type JSX } from 'react'
import { useAppStore } from '@/store'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  orderedProjectGroupFilterRows,
  UNGROUPED_PROJECT_GROUP_FILTER_ID
} from '../../../../../../shared/workspace-view/project-group-filter'

function groupFilterLabel(
  selectedIds: readonly string[],
  rows: readonly { id: string; name: string }[],
  includeUngrouped: boolean,
  t: Translate
): string {
  if (selectedIds.length === 0) {
    return t('auto.components.sidebar.SidebarGroupFilterSection.allGroups', 'All groups')
  }
  const selected = new Set(selectedIds)
  const named = rows.filter((row) => selected.has(row.id))
  const ungrouped = includeUngrouped && selected.has(UNGROUPED_PROJECT_GROUP_FILTER_ID)
  const count = named.length + (ungrouped ? 1 : 0) || selectedIds.length
  if (count === 1 && named[0] && !ungrouped) {
    return named[0].name
  }
  if (count === 1 && ungrouped && named.length === 0) {
    return t('auto.components.sidebar.SidebarGroupFilterSection.ungrouped', 'Ungrouped')
  }
  return t('auto.components.sidebar.SidebarGroupFilterSection.selectedGroups', '{{count}} groups', {
    count,
    defaultValue_one: '{{count}} group'
  })
}

export function SidebarGroupFilterSection({
  preserveWorkspaceBoardOpen = false
}: {
  preserveWorkspaceBoardOpen?: boolean
}): JSX.Element | null {
  const t = useTranslate()
  const projectGroups = useAppStore((s) => s.projectGroups)
  const repos = useAppStore((s) => s.repos)
  const filterProjectGroupIds = useAppStore((s) => s.filterProjectGroupIds)
  const setFilterProjectGroupIds = useAppStore((s) => s.setFilterProjectGroupIds)
  const rows = useMemo(() => orderedProjectGroupFilterRows(projectGroups), [projectGroups])
  const includeUngrouped = useMemo(
    () => projectGroups.length > 0 && repos.some((repo) => !repo.projectGroupId),
    [projectGroups.length, repos]
  )
  const selected = useMemo(() => new Set(filterProjectGroupIds), [filterProjectGroupIds])
  const allGroups = filterProjectGroupIds.length === 0

  const toggleGroup = (id: string): void => {
    if (allGroups) {
      setFilterProjectGroupIds([id])
      return
    }
    setFilterProjectGroupIds(
      filterProjectGroupIds.includes(id)
        ? filterProjectGroupIds.filter((candidate) => candidate !== id)
        : [...filterProjectGroupIds, id]
    )
  }

  if (rows.length + (includeUngrouped ? 1 : 0) < 2 && allGroups) {
    return null
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex flex-1 items-center justify-between gap-3">
          <span>{t('auto.components.sidebar.SidebarGroupFilterSection.groups', 'Groups')}</span>
          <span className="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
            {groupFilterLabel(filterProjectGroupIds, rows, includeUngrouped, t)}
          </span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-56"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <DropdownMenuCheckboxItem
          checked={allGroups}
          onCheckedChange={() => setFilterProjectGroupIds([])}
          onSelect={(event) => event.preventDefault()}
        >
          {t('auto.components.sidebar.SidebarGroupFilterSection.allGroups', 'All groups')}
        </DropdownMenuCheckboxItem>
        <div className="max-h-80 overflow-y-auto scrollbar-sleek">
          {rows.map((row) => (
            <DropdownMenuCheckboxItem
              key={row.id}
              checked={!allGroups && selected.has(row.id)}
              onCheckedChange={() => toggleGroup(row.id)}
              onSelect={(event) => event.preventDefault()}
            >
              <span
                className="truncate"
                style={row.depth > 0 ? { marginLeft: row.depth * 12 } : undefined}
              >
                {row.name}
              </span>
            </DropdownMenuCheckboxItem>
          ))}
          {includeUngrouped && (
            <DropdownMenuCheckboxItem
              checked={!allGroups && selected.has(UNGROUPED_PROJECT_GROUP_FILTER_ID)}
              onCheckedChange={() => toggleGroup(UNGROUPED_PROJECT_GROUP_FILTER_ID)}
              onSelect={(event) => event.preventDefault()}
            >
              {t('auto.components.sidebar.SidebarGroupFilterSection.ungrouped', 'Ungrouped')}
            </DropdownMenuCheckboxItem>
          )}
        </div>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
