import { Plus } from 'lucide-react'
import type { WorktreeSharedPathPickerState } from '@/components/settings/repository/worktrees/use-worktree-shared-paths'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function WorktreeSharedPathPicker({
  picker: { open, setOpen, query, setQuery, queryTrimmed, filtered, showLiteralItem, commit },
  paths,
  saving
}: {
  picker: WorktreeSharedPathPickerState
  paths: readonly string[]
  saving: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Plus className="size-3.5" />
          {t('auto.components.settings.WorktreeSymlinksSection.9a7cd44772', 'Add path')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={t(
              'auto.components.settings.WorktreeSymlinksSection.4cd2a4c077',
              'Type a path (e.g. .env or node_modules)…'
            )}
            value={query}
            onValueChange={setQuery}
            disabled={saving}
          />
          <CommandList>
            <CommandEmpty>
              {t(
                'auto.components.settings.WorktreeSymlinksSection.ab40b8a5f1',
                'No matches. Keep typing to add a custom path.'
              )}
            </CommandEmpty>
            {showLiteralItem ? (
              <CommandItem
                value={`__literal__:${queryTrimmed}`}
                disabled={saving}
                onSelect={() => commit(queryTrimmed)}
                className="items-center gap-2 px-3 py-2"
              >
                <Plus className="size-3.5 text-muted-foreground" />
                <span className="text-xs">
                  {t('auto.components.settings.WorktreeSymlinksSection.b2429aeb31', 'Add')}{' '}
                  <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{queryTrimmed}</code>
                </span>
              </CommandItem>
            ) : null}
            {filtered.map((entry) => {
              const alreadyAdded = paths.includes(entry.name)
              return (
                <CommandItem
                  key={entry.name}
                  value={entry.name}
                  disabled={alreadyAdded || saving}
                  onSelect={() => commit(entry.name)}
                  className={cn('items-center gap-2 px-3 py-2', alreadyAdded && 'opacity-50')}
                >
                  {entry.isDirectory ? (
                    <FolderIcon
                      folderPath={entry.name}
                      open={false}
                      className="size-3.5 text-muted-foreground"
                    />
                  ) : (
                    <FileTypeIcon
                      filePath={entry.name}
                      className="size-3.5 text-muted-foreground"
                    />
                  )}
                  <span className="truncate text-xs">{entry.name}</span>
                  {alreadyAdded ? (
                    <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground">
                      {t('auto.components.settings.WorktreeSymlinksSection.ea06227efa', 'added')}
                    </span>
                  ) : null}
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
