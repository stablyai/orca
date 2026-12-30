import { Check, ChevronsUpDown } from 'lucide-react'
import type { Dispatch, SetStateAction } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { Button } from '../../ui/button'
import { Command, CommandItem, CommandList } from '../../ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import RepoBadgeLabel from '../../repo/RepoBadgeLabel'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export const GLOBAL_SCOPE_KEY = '__global__'

export function getQuickCommandRepoLabel(repo: Pick<Repo, 'displayName' | 'path'>): string {
  return repo.displayName || repo.path
}

function ScopeTriggerLabel({
  showAll,
  effectiveSelection,
  repos,
  folderNameByScopeKey
}: {
  showAll: boolean
  effectiveSelection: ReadonlySet<string>
  repos: readonly Repo[]
  folderNameByScopeKey: ReadonlyMap<string, string>
}): React.JSX.Element {
  const t = useTranslate()
  if (showAll) {
    return <span>{t('auto.components.settings.QuickCommandsPane.c6b155911b', 'All commands')}</span>
  }
  const includesGlobal = effectiveSelection.has(GLOBAL_SCOPE_KEY)
  const selectedNames = [
    ...repos.filter((repo) => effectiveSelection.has(repo.id)).map((repo) => repo.displayName),
    ...[...folderNameByScopeKey]
      .filter(([key]) => effectiveSelection.has(key))
      .map(([, name]) => name)
  ]
  const parts: string[] = []
  if (includesGlobal) {
    parts.push('Global')
  }
  if (selectedNames.length > 0) {
    const [first, ...rest] = selectedNames
    parts.push(rest.length > 0 ? `${first} +${rest.length}` : first)
  }
  return (
    <span className="truncate">
      {parts.join(', ') || t('auto.components.settings.QuickCommandsPane.d1d0976320', 'None')}
    </span>
  )
}

export function QuickCommandsScopeFilter({
  repos,
  folderNameByScopeKey,
  effectiveSelection,
  showAll,
  scopePopoverOpen,
  setScopePopoverOpen,
  handleSelectAll,
  toggleScope
}: {
  repos: readonly Repo[]
  folderNameByScopeKey: ReadonlyMap<string, string>
  effectiveSelection: ReadonlySet<string>
  showAll: boolean
  scopePopoverOpen: boolean
  setScopePopoverOpen: Dispatch<SetStateAction<boolean>>
  handleSelectAll: () => void
  toggleScope: (key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Popover open={scopePopoverOpen} onOpenChange={setScopePopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={scopePopoverOpen}
            aria-label={t(
              'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.c25cf350ef',
              'Scope'
            )}
            className="h-8 min-w-52 justify-between px-3 text-xs font-normal"
          >
            <ScopeTriggerLabel
              showAll={showAll}
              effectiveSelection={effectiveSelection}
              repos={repos}
              folderNameByScopeKey={folderNameByScopeKey}
            />
            <ChevronsUpDown className="size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[min(320px,calc(100vw-1rem))] min-w-[var(--radix-popover-trigger-width)] p-0"
        >
          <Command>
            <div className="border-b border-border">
              <button
                type="button"
                onClick={handleSelectAll}
                onMouseDown={(event) => event.preventDefault()}
                className={cn(
                  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground',
                  showAll && 'opacity-80'
                )}
              >
                <Check
                  className={cn(
                    'size-3 text-muted-foreground',
                    showAll ? 'opacity-70' : 'opacity-0'
                  )}
                />
                <span>
                  {t('auto.components.settings.QuickCommandsPane.c6b155911b', 'All commands')}
                </span>
              </button>
            </div>
            <CommandList>
              <CommandItem
                value={GLOBAL_SCOPE_KEY}
                onSelect={() => toggleScope(GLOBAL_SCOPE_KEY)}
                className="items-center gap-2 px-3 py-1.5 text-xs"
              >
                <Check
                  className={cn(
                    'size-3 text-muted-foreground',
                    effectiveSelection.has(GLOBAL_SCOPE_KEY) ? 'opacity-70' : 'opacity-0'
                  )}
                />
                <span>{t('auto.components.settings.QuickCommandsPane.8c877dec41', 'Global')}</span>
              </CommandItem>
              {repos.map((repo) => {
                const isSelected = effectiveSelection.has(repo.id)
                return (
                  <CommandItem
                    key={repo.id}
                    value={repo.id}
                    onSelect={() => toggleScope(repo.id)}
                    className="items-center gap-2 px-3 py-1.5 text-xs"
                  >
                    <Check
                      className={cn(
                        'size-3 text-muted-foreground',
                        isSelected ? 'opacity-70' : 'opacity-0'
                      )}
                    />
                    <RepoBadgeLabel
                      name={getQuickCommandRepoLabel(repo)}
                      color={repo.badgeColor}
                      repo={repo}
                      className="max-w-full"
                    />
                  </CommandItem>
                )
              })}
              {[...folderNameByScopeKey].map(([key, name]) => (
                <CommandItem
                  key={key}
                  value={key}
                  onSelect={() => toggleScope(key)}
                  className="items-center gap-2 px-3 py-1.5 text-xs"
                >
                  <Check
                    className={cn(
                      'size-3 text-muted-foreground',
                      effectiveSelection.has(key) ? 'opacity-70' : 'opacity-0'
                    )}
                  />
                  <span className="truncate">{name}</span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
