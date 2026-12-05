import React, { useState } from 'react'
import { Lock } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { GiteaAccountRepository } from '../../../../../../shared/gitea/gitea-types'
import {
  ambiguousGiteaRepositoryNames,
  giteaRepositoryServerLabel
} from './gitea-account-repository-labels'

const FILTER_THRESHOLD = 8

export function GiteaAccountRepositoryList({
  repositories,
  selectedCloneUrl,
  disabled,
  onSelect
}: {
  repositories: GiteaAccountRepository[]
  selectedCloneUrl: string
  disabled: boolean
  onSelect: (cloneUrl: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [filter, setFilter] = useState('')
  const needle = filter.trim().toLowerCase()
  const visible = needle
    ? repositories.filter((repository) => repository.fullName.toLowerCase().includes(needle))
    : repositories
  const ambiguousNames = ambiguousGiteaRepositoryNames(repositories)
  const listLabel = t(
    'auto.components.sidebar.AddRepoSteps.giteaAccountRepositories',
    'Gitea repositories'
  )

  return (
    <div className="space-y-1">
      <label className="text-[11px] font-medium text-muted-foreground">{listLabel}</label>
      {repositories.length > FILTER_THRESHOLD && (
        <Input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t(
            'auto.components.sidebar.AddRepoSteps.giteaAccountRepositoryFilter',
            'Filter repositories'
          )}
          aria-label={t(
            'auto.components.sidebar.AddRepoSteps.giteaAccountRepositoryFilter',
            'Filter repositories'
          )}
          spellCheck={false}
          className="h-8 text-xs"
          disabled={disabled}
        />
      )}
      <ul
        aria-label={listLabel}
        className="scrollbar-sleek max-h-40 overflow-y-auto rounded-md border border-border p-1"
      >
        {visible.map((repository) => (
          <li key={repository.cloneUrl}>
            <button
              type="button"
              disabled={disabled}
              data-current={repository.cloneUrl === selectedCloneUrl ? 'true' : undefined}
              title={repository.description ?? undefined}
              onClick={() => onSelect(repository.cloneUrl)}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-xs outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[current=true]:bg-accent"
            >
              <span className="min-w-0 flex-1 truncate">
                {repository.fullName}
                {ambiguousNames.has(repository.fullName.toLowerCase()) && (
                  <span className="text-muted-foreground">
                    {' · '}
                    {giteaRepositoryServerLabel(repository)}
                  </span>
                )}
              </span>
              {repository.isPrivate && (
                <Lock aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
