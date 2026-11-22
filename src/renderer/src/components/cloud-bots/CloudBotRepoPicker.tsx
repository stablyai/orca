// New bot → Orca Cloud: the repository the bot works in, searchable, from the team's GitHub app.
import React, { useState } from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { RepoOption } from '../../../../shared/cloud-bots-ipc/cloud-bots-repo-options'

export function CloudBotRepoPicker({
  id,
  repos,
  value,
  onChange,
  disabled
}: {
  id: string
  repos: readonly RepoOption[]
  value: number | null
  onChange: (repo: RepoOption) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const chosen = repos.find((repo) => repo.githubRepoId === value) ?? null
  const search = t('cloudBots.new.searchRepos', 'Search repositories')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal"
        >
          <span className={cn('min-w-0 truncate', chosen ? null : 'text-muted-foreground')}>
            {chosen?.fullName ?? t('cloudBots.new.pickRepo', 'Pick a repository')}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-[min(18rem,calc(100vw-2rem))] p-0"
      >
        <Command label={search}>
          <CommandInput placeholder={search} aria-label={search} />
          <CommandList>
            <CommandEmpty>{t('cloudBots.new.noRepoMatch', 'No repositories match')}</CommandEmpty>
            {repos.map((repo) => (
              <CommandItem
                key={repo.githubRepoId}
                value={repo.fullName}
                onSelect={() => {
                  onChange(repo)
                  setOpen(false)
                }}
                className="gap-2"
              >
                <Check
                  className={cn(
                    'size-3.5 text-muted-foreground',
                    repo.githubRepoId === value ? 'opacity-70' : 'opacity-0'
                  )}
                />
                <span className="min-w-0 truncate">{repo.fullName}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
