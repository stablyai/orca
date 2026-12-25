import React, { useEffect, useMemo, useState } from 'react'
import { LoaderCircle } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { jiraSearchUsers } from '@/runtime/jira/runtime-jira-user-fields-client'
import type { RowLessSource as RuntimeJiraSettings } from '@/runtime/hosts/selection/default-creation-host'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { JiraUser } from '../../../../../../shared/jira/jira-types'

const USER_SEARCH_DEBOUNCE_MS = 250

export function JiraUserOptionList({
  users,
  onSelect
}: {
  users: JiraUser[]
  onSelect: (user: JiraUser) => void
}): React.JSX.Element {
  return (
    <>
      {users.map((user) => (
        <button
          key={user.accountId}
          type="button"
          onClick={() => onSelect(user)}
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
        >
          {user.avatarUrl ? (
            <img src={user.avatarUrl} alt="" className="size-5 rounded-full" />
          ) : null}
          <span className="truncate">{user.displayName}</span>
        </button>
      ))}
    </>
  )
}

/** User fields require accountId values; Jira rejects display-name strings. */
export type JiraUserPickerFixedOption = {
  key: string
  label: string
  onSelect: () => void
}

export function JiraUserPicker({
  providerSettings,
  siteId,
  value,
  selectedUser,
  onSelect,
  disabled,
  label,
  fixedOptions,
  searchUsers,
  allowKnownUserId
}: {
  providerSettings: RuntimeJiraSettings
  siteId?: string | null
  value: string
  selectedUser: JiraUser | null
  onSelect: (user: JiraUser) => void
  disabled?: boolean
  label: string
  /** Rows pinned above the search results, e.g. "Automatic" or "Assign to me". */
  fixedOptions?: JiraUserPickerFixedOption[]
  /** Replaces the site-wide user search, e.g. with a project-scoped assignable search. Must be referentially stable. */
  searchUsers?: (query: string) => Promise<JiraUser[]>
  allowKnownUserId?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [users, setUsers] = useState<JiraUser[]>([])
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)
  const knownUserId = query.trim()

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    setLoading(true)
    setSearchError(null)
    const timer = setTimeout(() => {
      void (searchUsers ? searchUsers(query) : jiraSearchUsers(providerSettings, query, siteId))
        .then((found) => {
          if (!cancelled) {
            setUsers(found)
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setUsers([])
            // An empty detail falls back to a generic message where it is shown.
            setSearchError(readIpcErrorDetail(error) ?? '')
          }
        })
        .finally(() => {
          if (!cancelled) {
            setLoading(false)
          }
        })
    }, USER_SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, providerSettings, query, retryNonce, searchUsers, siteId])

  const triggerLabel = useMemo(() => {
    if (selectedUser?.displayName) {
      return selectedUser.displayName
    }
    return (
      value ||
      t('components.jiraUserPicker.select', 'Select {{value0}}', {
        value0: label
      })
    )
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [label, selectedUser, value, languageRevision, t])
  const searchLabel = t('components.jiraUserPicker.search', 'Search users')

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={label}
          className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2 text-left text-[12px] transition hover:bg-muted/40 disabled:opacity-50"
        >
          <span className={value ? 'truncate' : 'truncate text-muted-foreground'}>
            {triggerLabel}
          </span>
          {loading ? <LoaderCircle className="size-3 shrink-0 animate-spin" /> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent className="popover-scroll-content scrollbar-sleek w-64 p-1" align="start">
        <Input
          aria-label={searchLabel}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchLabel}
          className="mb-1 h-7 text-[12px]"
          autoFocus
        />
        {fixedOptions?.map((option) => (
          <button
            key={option.key}
            type="button"
            onClick={() => {
              option.onSelect()
              setOpen(false)
            }}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
          >
            {option.label}
          </button>
        ))}
        {searchError !== null && !loading ? (
          <div className="px-2 py-1.5 text-[12px]" role="alert">
            <p className="text-destructive">
              {searchError ||
                t('components.jiraUserPicker.searchFailed', 'Could not search users.')}
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((nonce) => nonce + 1)}
              className="mt-1 rounded-sm px-1.5 py-0.5 hover:bg-accent"
            >
              {t('jira.transitions.retry', 'Retry')}
            </button>
          </div>
        ) : users.length === 0 && !loading ? (
          <p className="px-2 py-1.5 text-[12px] text-muted-foreground">
            {t('components.jiraUserPicker.empty', 'No users found')}
          </p>
        ) : (
          <JiraUserOptionList
            users={users}
            onSelect={(user) => {
              onSelect(user)
              setOpen(false)
            }}
          />
        )}
        {allowKnownUserId && knownUserId ? (
          <button
            type="button"
            onClick={() => {
              onSelect({ accountId: knownUserId, displayName: knownUserId })
              setOpen(false)
            }}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent"
          >
            {t('components.jiraUserPicker.useKnownId', 'Use known user ID "{{value0}}"', {
              value0: knownUserId
            })}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
