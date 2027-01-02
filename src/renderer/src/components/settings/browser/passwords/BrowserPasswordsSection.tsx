import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { KeyRound, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type {
  BrowserPasswordEntrySummary,
  BrowserPasswordImportResult,
  BrowserPasswordsStatus
} from '#shared/browser/passwords/browser-passwords-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { BrowserPasswordPreferences } from './BrowserPasswordPreferences'
import {
  BrowserPasswordEntryDialog,
  type BrowserPasswordEntryFormStart
} from './BrowserPasswordEntryDialog'
import { BrowserPasswordImportMenu } from './BrowserPasswordImportMenu'
import { BrowserPasswordList } from './BrowserPasswordList'
import { BrowserPasswordNeverList } from './BrowserPasswordNeverList'
import { toastBrowserPasswordImportResult } from './browser-password-import-toast'
import { browserPasswordHostOf, getBrowserPasswordsSearchEntry } from './browser-passwords-copy'

type VaultView = {
  status: BrowserPasswordsStatus | null
  entries: BrowserPasswordEntrySummary[]
  neverOrigins: string[]
  loadedAt: number | null
}

// Below this many logins every row fits on screen, so a search field is noise.
const SEARCH_THRESHOLD = 6

type BrowserPasswordsSectionProps = {
  browserProfileId: string
  profileLabel: string
  settings: Pick<
    GlobalSettings,
    'browserPasswordsOfferToSave' | 'browserPasswordsFillRequiresReauth'
  >
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

/** Saved logins for the profile picked under Session & Cookies, as Extensions does. */
export function BrowserPasswordsSection(props: BrowserPasswordsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getBrowserPasswordsSearchEntry(t)
  return (
    <SearchableSetting
      id="browser-passwords"
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
    >
      <BrowserPasswordsProfile key={props.browserProfileId} {...props} />
    </SearchableSetting>
  )
}

function BrowserPasswordsProfile({
  browserProfileId,
  profileLabel,
  settings,
  updateSettings
}: BrowserPasswordsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const api = window.api.browserPasswords
  const confirm = useConfirmationDialog()
  const [view, setView] = useState<VaultView>({
    status: null,
    entries: [],
    neverOrigins: [],
    loadedAt: null
  })
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<BrowserPasswordEntryFormStart | null>(null)
  const editRequest = useRef(0)

  const refresh = useCallback(async () => {
    const [status, entries, neverOrigins] = await Promise.all([
      api.getStatus({ browserProfileId }),
      api.list({ browserProfileId }),
      api.listNever({ browserProfileId })
    ])
    setView({
      status,
      entries: entries ?? [],
      neverOrigins: neverOrigins ?? [],
      loadedAt: Date.now()
    })
    if (entries?.length === 0) {
      setQuery('')
    }
  }, [api, browserProfileId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const visibleEntries = useMemo(() => {
    const searchWords = toSearchWords(query)
    return searchWords.length > 0
      ? view.entries.filter((item) => {
          const text = foldSearchText(`${item.origin}\n${item.username}`)
          return searchWords.every((word) => includesComposedSearchText(text, word))
        })
      : view.entries
  }, [view.entries, query])

  const runImport = async (run: () => Promise<BrowserPasswordImportResult>): Promise<void> => {
    toastBrowserPasswordImportResult(await run())
    await refresh()
  }
  const importCsv = (): void => void runImport(() => api.importCsv({ browserProfileId }))

  const authFailed = (): void => {
    toast.error(t('settings.browser.passwords.authFailed', 'Could not confirm it was you'))
  }

  const openAdd = (): void => {
    editRequest.current += 1
    setForm({ mode: 'add' })
  }

  // Why Touch ID before the dialog opens: the edit form shows the saved password.
  const edit = async (item: BrowserPasswordEntrySummary): Promise<void> => {
    const request = ++editRequest.current
    const details = await api.getEntryDetails({ browserProfileId, entryId: item.id })
    if (request !== editRequest.current) {
      return
    }
    if (!details.ok) {
      if (details.reason === 'auth-failed') {
        authFailed()
      } else {
        // The row may be stale: another window can have changed the saved logins.
        await refresh()
      }
      return
    }
    setForm({
      mode: 'edit',
      entryId: item.id,
      site: browserPasswordHostOf(item.origin),
      username: item.username,
      password: details.password,
      note: details.note
    })
  }

  const copy = async (item: BrowserPasswordEntrySummary): Promise<void> => {
    const result = await api.copyPassword({ browserProfileId, entryId: item.id })
    if (result.ok) {
      toast.success(
        t(
          'settings.browser.passwords.copied',
          'Password copied. Orca clears it from the clipboard in 2 minutes.'
        )
      )
    } else if (result.reason === 'auth-failed') {
      authFailed()
    } else {
      toast.error(t('browser.grabToast.copyFailed', "Couldn't copy"))
      await refresh()
    }
  }

  const remove = async (item: BrowserPasswordEntrySummary): Promise<void> => {
    const confirmed = await confirm({
      title: t('common.delete', 'Delete'),
      description: [
        browserPasswordHostOf(item.origin),
        item.username || t('settings.browser.passwords.noUsername', '(no username)'),
        t(
          'settings.browser.passwords.deleteConfirmDescription',
          'Orca won’t fill it anymore. This can’t be undone.'
        )
      ].join('\n'),
      confirmLabel: t('settings.browser.passwords.deleteConfirm', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    if (!(await api.deleteEntry({ browserProfileId, entryId: item.id }))) {
      toast.error(t('settings.browser.passwords.deleteAllFailed', 'Could not delete password data'))
    }
    await refresh()
  }

  const removeNever = async (origin: string): Promise<void> => {
    if (!(await api.removeNever({ browserProfileId, origin }))) {
      toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
    }
    await refresh()
  }

  const deleteAll = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('common.delete', 'Delete'),
      description: t(
        'settings.browser.passwords.deleteAllConfirmDescription',
        'All saved passwords, notes, and never-save sites in the {{profile}} profile will be permanently deleted. This can’t be undone.',
        { profile: profileLabel }
      ),
      confirmLabel: t('common.delete', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    const result = await api.deleteAll({ browserProfileId })
    if (result.ok) {
      toast.success(t('settings.browser.passwords.deletedAll', 'Password data deleted'))
      await refresh()
    } else if (result.reason === 'auth-failed') {
      authFailed()
    } else {
      toast.error(t('settings.browser.passwords.deleteAllFailed', 'Could not delete password data'))
    }
  }

  const passwordImportBlocked = useOrcaTeamFeatureBlocked(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport
  )
  const unavailableReason =
    view.status && !view.status.availability.available ? view.status.availability.reason : null
  const ready = view.loadedAt !== null && !unavailableReason
  const actionsDisabled = !ready || view.status === null

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 grow basis-44 space-y-0.5">
          <Label>{getBrowserPasswordsSearchEntry(t).title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.browser.passwords.profileDescription',
              'Orca fills a {{profile}} login only when you select it under a sign-in field.',
              { profile: profileLabel }
            )}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {!passwordImportBlocked && (
            <BrowserPasswordImportMenu
              browserProfileId={browserProfileId}
              disabled={actionsDisabled}
              onImportCsv={importCsv}
              onImported={() => void refresh()}
            />
          )}
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={actionsDisabled}
            onClick={openAdd}
          >
            <Plus />
            {t('settings.browser.passwords.add', 'Add')}
          </Button>
        </div>
      </div>

      {unavailableReason ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5">
          <p className="text-sm">
            {t(
              'settings.browser.passwords.unavailableTitle',
              'Saved passwords are off on this computer'
            )}
          </p>
          <p className="text-xs text-muted-foreground">{unavailableReason}</p>
        </div>
      ) : null}

      <BrowserPasswordPreferences
        settings={settings}
        updateSettings={updateSettings}
        reauthMethod={view.status?.reauthMethod ?? null}
      />

      {ready && view.entries.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border/60 bg-card/30 px-4 py-6 text-center">
          <KeyRound className="size-5 text-muted-foreground opacity-60 forced-colors:opacity-100" />
          <div className="space-y-1">
            <p className="text-sm">
              {t('settings.browser.passwords.emptyTitle', 'No saved passwords yet')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.browser.passwords.empty',
                'Save logins after signing in or import them from a browser or CSV file.'
              )}
            </p>
          </div>
        </div>
      ) : null}

      {ready && view.entries.length > 0 ? (
        <div className="space-y-2">
          {view.entries.length > SEARCH_THRESHOLD || query.length > 0 ? (
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('settings.browser.passwords.search', 'Search {{count}} passwords', {
                count: view.entries.length
              })}
              aria-label={t('settings.browser.passwords.searchLabel', 'Search passwords')}
              density="compact"
            />
          ) : null}
          {visibleEntries.length > 0 ? (
            <BrowserPasswordList
              entries={visibleEntries}
              now={view.loadedAt ?? 0}
              actions={{
                onCopy: (item) => void copy(item),
                onEdit: (item) => void edit(item),
                onDelete: (item) => void remove(item)
              }}
            />
          ) : (
            <p className="py-4 text-center text-xs text-muted-foreground">
              {t('settings.browser.passwords.noMatches', 'No saved passwords match.')}
            </p>
          )}
        </div>
      ) : null}

      {ready ? (
        <BrowserPasswordNeverList
          origins={view.neverOrigins}
          onRemove={(origin) => void removeNever(origin)}
        />
      ) : null}

      {ready ? (
        <SettingsRow
          className="border-t border-border/50"
          label={t('settings.browser.passwords.deleteAllTitle', 'Delete all password data')}
          description={t(
            'settings.browser.passwords.deleteAllDescription',
            'Every saved password, note and never-save site in the {{profile}} profile.',
            { profile: profileLabel }
          )}
          control={
            <Button type="button" variant="destructive" size="xs" onClick={() => void deleteAll()}>
              {t('settings.browser.passwords.deleteAllAction', 'Delete…')}
            </Button>
          }
        />
      ) : null}

      <BrowserPasswordEntryDialog
        browserProfileId={browserProfileId}
        start={form}
        onDone={(saved) => {
          setForm(null)
          if (saved) {
            void refresh()
          }
        }}
      />
    </>
  )
}
