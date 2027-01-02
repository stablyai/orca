import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  getBrowserProfileHostId,
  hasCompleteBrowserProfilesForHost
} from '@/store/slices/browser/hosts/browser-host-state'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { appStoreActions } from '@/store/actions'

// Radix forbids empty item values; this one means "follow the Browser setting".
const INHERIT_VALUE = '__browser_setting__'

export function getRepositoryBrowserProfileSearchEntry(
  t: Translate = translate
): SettingsSearchEntry {
  return {
    title: t('components.RepositoryBrowserProfileSection.title', 'Browser profile'),
    description: t(
      'components.RepositoryBrowserProfileSection.description',
      'New tabs, including agent tabs, use this profile. Use the same profile across projects to share logins.'
    ),
    keywords: searchKeywords(
      [
        ['components.RepositoryBrowserProfileSection.keywordProfile', 'browser profile'],
        ['components.RepositoryBrowserProfileSection.keywordCookies', 'cookies'],
        ['components.RepositoryBrowserProfileSection.keywordSignIn', 'sign in']
      ],
      t
    )
  }
}

export function RepositoryBrowserProfileSection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  updateRepo: (
    repoId: string,
    updates: { browserProfileId: string | null }
  ) => void | Promise<boolean>
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getRepositoryBrowserProfileSearchEntry(t)
  const selectLabelId = useId()
  const loadStatusId = useId()
  const [saveFailed, setSaveFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const profileHostId = getBrowserProfileHostId(getRepoExecutionHostId(repo))
  const profiles = useAppStoreEntry('browserSessionProfilesByHostId', profileHostId)
  // Only a complete, successfully read listing proves a saved profile pick was deleted.
  const loaded = useAppStoreFields(
    ['browserSessionProfilesByHostId', 'browserSessionProfilesCompleteByHostId'],
    (state) => hasCompleteBrowserProfilesForHost(state, profileHostId)
  )
  const unavailable =
    profiles !== undefined &&
    !loaded &&
    (profileHostId !== LOCAL_EXECUTION_HOST_ID ||
      profiles.some((profile) => profile.id === 'default'))
  const pending = useAppStoreEntry('pendingBrowserProfileLists', profileHostId) ?? false
  const retryFocus = useRef<string | null>(null)
  const profileSelect = useRef<HTMLButtonElement>(null)
  const scopeSetting = useAppStoreKey(
    'settings',
    (settings) => settings?.browserProfileScope ?? 'shared'
  )
  // Why: the per-repo/workspace scopes apply only to pages on this desktop; a paired runtime uses its default.
  const scope = profileHostId === LOCAL_EXECUTION_HOST_ID ? scopeSetting : 'shared'

  useLayoutEffect(() => {
    if (!unavailable && retryFocus.current === profileHostId) {
      profileSelect.current?.focus({ preventScroll: true })
    }
    retryFocus.current = null
  }, [profileHostId, unavailable])

  useEffect(() => {
    const load = (): void => void appStoreActions.fetchBrowserSessionProfiles(profileHostId)
    load()
    const host = parseExecutionHostId(profileHostId)
    // A listing that failed while the paired host was away is read again once it is back.
    return host?.kind === 'runtime'
      ? subscribeRuntimeHostContactRegained(host.environmentId, load)
      : undefined
  }, [profileHostId])

  const picked = repo.browserProfileId
  // Orca-managed repo/workspace profiles go away with their owner, so they're offered only when already picked.
  const choices = (profiles ?? []).filter((profile) => !profile.owner || profile.id === picked)
  const pickMissing = Boolean(picked) && loaded && !choices.some((p) => p.id === picked)
  const value = picked || INHERIT_VALUE
  const scopeLabel =
    scope === 'repo'
      ? t('settings.browser.profileScope.optionRepo', 'Per repo')
      : scope === 'worktree'
        ? t('settings.browser.profileScope.optionWorktree', 'Per workspace')
        : t('settings.browser.profileScope.optionShared', 'Shared')

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={[repo.displayName, ...(entry.keywords ?? [])]}
      className="space-y-3 py-3"
      forceVisible={forceVisible}
    >
      <div className="min-w-0 space-y-1">
        <div className="text-sm font-semibold">{entry.title}</div>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <div className="space-y-1.5">
        <span id={selectLabelId} className="text-xs text-muted-foreground">
          {t('components.RepositoryBrowserProfileSection.selectLabel', 'Profile for new tabs')}
        </span>
        <Select
          value={value}
          disabled={!loaded || saving}
          onValueChange={(next) => {
            if (next === value) {
              return
            }
            setSaveFailed(false)
            // Why: the row updates only when the host answers, so a second pick before then would be lost.
            setSaving(true)
            void Promise.resolve(
              updateRepo(repo.id, { browserProfileId: next === INHERIT_VALUE ? null : next })
            )
              .then((saved) => setSaveFailed(saved === false))
              .catch(() => setSaveFailed(true))
              .finally(() => setSaving(false))
          }}
        >
          <SelectTrigger
            ref={profileSelect}
            size="sm"
            className="h-auto! min-h-8 w-full text-left whitespace-normal wrap-anywhere"
            aria-labelledby={selectLabelId}
            aria-describedby={unavailable ? loadStatusId : undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={INHERIT_VALUE}>
              {t(
                'components.RepositoryBrowserProfileSection.inherit',
                'Browser setting ({{scope}})',
                { scope: scopeLabel }
              )}
            </SelectItem>
            <SelectSeparator />
            {pickMissing && picked ? (
              // A distinct value, so choosing the Browser setting still clears the stale pick.
              <SelectItem value={picked} disabled>
                {t('components.RepositoryBrowserProfileSection.deletedOption', 'Deleted profile')}
              </SelectItem>
            ) : null}
            {choices.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                {profile.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {unavailable ? (
        <div className="flex items-center justify-between gap-2">
          <p id={loadStatusId} role="status" className="min-w-0 text-xs text-muted-foreground">
            {pending
              ? t('common.loading', 'Loading…')
              : t(
                  'components.RepositoryBrowserProfileSection.loadFailed',
                  "Couldn't load browser profiles from this project's host."
                )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-disabled={pending}
            aria-describedby={loadStatusId}
            onFocus={() => {
              retryFocus.current = profileHostId
            }}
            onBlur={() => {
              retryFocus.current = null
            }}
            onClick={
              pending
                ? undefined
                : () => void appStoreActions.fetchBrowserSessionProfiles(profileHostId)
            }
          >
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      {pickMissing ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.RepositoryBrowserProfileSection.deleted',
            'The profile picked for this project was deleted, so new tabs follow the Browser setting.'
          )}
        </p>
      ) : null}
      {saveFailed ? (
        <p className="text-xs text-destructive">
          {t(
            'components.RepositoryBrowserProfileSection.saveFailed',
            "Couldn't save the browser profile. The Orca on this project's host may need an update."
          )}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
