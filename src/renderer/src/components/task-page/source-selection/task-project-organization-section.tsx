import { Check } from 'lucide-react'
import { CommandGroup, CommandItem, CommandSeparator } from '@/components/ui/command'
import { cn } from '@/lib/class-names'
import {
  indexOfRepoSearchText,
  isRepoSearchQueryTooLarge,
  toRepoSearchQuery
} from '@/lib/workspace/catalog/repo-search'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskRepoOrganization } from '#shared/work-items/task-repo-organizations'

export function searchTaskOrganizations(
  organizations: readonly TaskRepoOrganization[],
  rawQuery: string
): readonly TaskRepoOrganization[] {
  if (isRepoSearchQueryTooLarge(rawQuery)) {
    return []
  }
  const query = toRepoSearchQuery(rawQuery)
  return query.lower
    ? organizations.filter(({ label }) => indexOfRepoSearchText(label, query) !== -1)
    : organizations
}

export function TaskProjectOrganizationSection({
  organizations,
  selectedKey,
  onToggle
}: {
  organizations: readonly TaskRepoOrganization[]
  selectedKey: string | undefined
  onToggle: (organization: TaskRepoOrganization) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (organizations.length === 0) {
    return null
  }
  return (
    <>
      <CommandGroup
        heading={t('auto.components.task.project.source.combobox.organizations', 'Organizations')}
      >
        {organizations.map((organization) => (
          <CommandItem
            key={organization.key}
            value={`organization:${organization.key}`}
            density="flush"
            onSelect={() => onToggle(organization)}
            onMouseDown={(event) => event.preventDefault()}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-xs">
              <Check
                className={cn(
                  'size-3 text-muted-foreground',
                  organization.key === selectedKey ? 'opacity-70' : 'opacity-0'
                )}
              />
              <span className="min-w-0 truncate">{organization.label}</span>
            </div>
          </CommandItem>
        ))}
      </CommandGroup>
      <CommandSeparator alwaysRender />
    </>
  )
}
