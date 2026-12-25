import { useMemo } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

export function TaskFolderRepoPicker({
  gitMembers,
  selected,
  pick
}: {
  gitMembers: readonly TaskFolderMemberCheckout[]
  selected: TaskFolderMemberCheckout
  pick: (checkoutPath: string) => void
}) {
  const t = useTranslate()
  const duplicateDisplayNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const member of gitMembers) {
      counts.set(member.displayName, (counts.get(member.displayName) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name))
  }, [gitMembers])
  const selectedLabel = duplicateDisplayNames.has(selected.displayName)
    ? `${selected.displayName} · ${selected.relativePath}`
    : selected.displayName

  return (
    <div className="flex min-w-0 items-center gap-1 border-b border-border/60 px-3 py-1.5">
      {gitMembers.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="min-w-0 max-w-full shrink"
              title={selected.checkoutPath}
              aria-label={`${t('sourceControl.multiRepo.selectRepo', 'Select repository')}, ${selectedLabel}`}
            >
              <span className="min-w-0 truncate">{selectedLabel}</span>
              <ChevronDown className="size-3 shrink-0 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56 max-w-[calc(100vw-1rem)]">
            {gitMembers.map((member) => (
              <DropdownMenuItem
                key={`${member.memberId}::${member.checkoutPath}`}
                title={member.checkoutPath}
                onSelect={() => pick(member.checkoutPath)}
              >
                <Check
                  className={cn(
                    'size-3.5 shrink-0',
                    member === selected ? 'opacity-100' : 'opacity-0'
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{member.displayName}</span>
                {duplicateDisplayNames.has(member.displayName) ? (
                  <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                    {member.relativePath}
                  </span>
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span
          className="min-w-0 truncate text-xs font-medium text-foreground"
          title={selected.checkoutPath}
        >
          {selected.displayName}
        </span>
      )}
    </div>
  )
}
