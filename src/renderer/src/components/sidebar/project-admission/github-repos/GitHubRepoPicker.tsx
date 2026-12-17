import React, { useId, useState } from 'react'
import { GitFork, Lock, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { GitHubIcon } from '../../../icons/GitHubIcon'
import { useGitHubCloneableRepositories } from './use-github-cloneable-repositories'

type GitHubRepoPickerProps = {
  selectedCloneUrl: string
  disabled?: boolean
  autoFocus?: boolean
  onSelect: (cloneUrl: string) => void
}

export function GitHubRepoPicker({
  selectedCloneUrl,
  disabled = false,
  autoFocus = false,
  onSelect
}: GitHubRepoPickerProps): React.JSX.Element | null {
  const t = useTranslate()
  const filterFieldId = useId()
  const [filter, setFilter] = useState('')
  const { status, repositories, isSearching } = useGitHubCloneableRepositories(filter)
  if (status === 'unsupported') {
    return null
  }

  return (
    <div className="space-y-1">
      <label
        htmlFor={filterFieldId}
        className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
      >
        <GitHubIcon className="size-3" />
        {t('auto.components.sidebar.GitHubRepoPicker.label', 'From GitHub')}
      </label>
      {status === 'unavailable' ? (
        <p className="text-[11px] text-muted-foreground">
          {t(
            'auto.components.sidebar.GitHubRepoPicker.unavailable',
            'Sign in with the GitHub CLI (gh auth login) to browse your repositories.'
          )}
        </p>
      ) : (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id={filterFieldId}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t(
                'auto.components.sidebar.GitHubRepoPicker.searchPlaceholder',
                'Search your repositories or all of GitHub'
              )}
              inset="leadingIcon"
              adornment="trailing"
              className="h-8"
              disabled={disabled}
              autoFocus={autoFocus}
            />
            {isSearching && (
              <span className="absolute right-2.5 top-1/2 flex -translate-y-1/2 text-muted-foreground">
                <LoadingSpinner className="size-3.5" />
              </span>
            )}
          </div>
          <div
            role="listbox"
            aria-label={t('auto.components.sidebar.GitHubRepoPicker.label', 'From GitHub')}
            className="scrollbar-sleek max-h-44 overflow-y-auto rounded-md border border-border"
          >
            {status === 'loading' ? (
              <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] text-muted-foreground">
                <LoadingSpinner className="size-3.5" />
                {t('auto.components.sidebar.GitHubRepoPicker.loading', 'Loading repositories...')}
              </div>
            ) : repositories.length === 0 ? (
              <p className="px-2.5 py-2 text-[11px] text-muted-foreground">
                {isSearching
                  ? t('auto.components.sidebar.GitHubRepoPicker.searching', 'Searching GitHub...')
                  : t('auto.components.sidebar.GitHubRepoPicker.empty', 'No repositories found')}
              </p>
            ) : (
              repositories.map((repo) => {
                const selected = repo.cloneUrl === selectedCloneUrl
                return (
                  <button
                    key={repo.fullName}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={disabled}
                    onClick={() => onSelect(repo.cloneUrl)}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 px-2.5 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-50',
                      selected && 'bg-accent'
                    )}
                  >
                    <span className="flex w-full min-w-0 items-center gap-1.5 text-xs">
                      <span className="truncate">{repo.fullName}</span>
                      {repo.isPrivate && <Lock className="size-3 shrink-0 text-muted-foreground" />}
                      {repo.isFork && <GitFork className="size-3 shrink-0 text-muted-foreground" />}
                    </span>
                    {repo.description && (
                      <span className="w-full truncate text-[11px] text-muted-foreground">
                        {repo.description}
                      </span>
                    )}
                  </button>
                )
              })
            )}
          </div>
        </>
      )}
    </div>
  )
}
