// @protected-copy: data selection and extension permissions in the import dialog.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { KeyRound, Puzzle } from 'lucide-react'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { type Translate, useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_BROWSER_IMPORT_SELECTION,
  effectiveImportCategories,
  hasAnyCategorySelected,
  type BrowserImportSourceOption
} from '@/lib/browser/cookies/browser-data-import-model'
import type {
  BrowserDataImportSelection,
  BrowserImportFile,
  BrowserImportFolderPreview,
  BrowserImportPreview
} from '#shared/browser/import/browser-data-import-types'
import {
  describeBrowserExtensionAccess,
  describeUnsupportedBrowserExtensionFeatures
} from '../assemble-chrome/extensions/browser-extension-permission-messages'
import { BrowserDataImportCategoryList } from './BrowserDataImportCategoryList'
import { ExportNote, type ImportFiles } from './BrowserDataImportFiles'
import { folderMessage } from './BrowserDataImportFolder'
import { BrowserDataImportResultsCard, importResultTitle } from './BrowserDataImportResultsCard'
import { ImportBody, ImportHeader, ImportNote } from './BrowserImportLayout'
import type { BrowserCookieImportSiteScopeState } from './browser-cookie-import-site-scope'
import type { BrowserImportSources } from './use-browser-import-sources'
import type { DataImporter, ImportProgress } from './use-browser-data-import'

type ReviewProps = {
  source: BrowserImportSourceOption
  sources: BrowserImportSources
  siteScope: BrowserCookieImportSiteScopeState
  initial?: Partial<BrowserDataImportSelection>
  files: ImportFiles
  importer: DataImporter
  destination: string
  back: () => void
  close: () => void
  more: () => void
}

function Approval({ importer, back }: Pick<ReviewProps, 'importer' | 'back'>) {
  const t = useTranslate()
  const { progress, approval, approve } = importer
  const items = approval?.importReview?.items ?? []
  const categories = progress?.run.categories
  const only =
    progress?.retrying || (!categories?.history && !categories?.passwords && !categories?.cookies)
  return (
    <>
      <ImportHeader
        title={t('browser.import.extensions.install', 'Install {{count}} extensions?', {
          count: items.length,
          defaultValue_one: 'Install {{count}} extension?'
        })}
        description={t('browser.import.extensions.what', 'What each one can do in Orca’s browser')}
        back={back}
      />
      <ImportBody>
        <ul>
          {items.map((item) => {
            const access = describeBrowserExtensionAccess(item.permissions, item.hostPermissions, t)
            if (
              item.permissions.includes('activeTab') &&
              !item.hostPermissions.includes('<all_urls>')
            ) {
              access.push(
                item.permissions.includes('scripting')
                  ? t(
                      'browser.import.extensions.changeTab',
                      'Read and change the current page when you click it'
                    )
                  : t(
                      'browser.import.extensions.readTab',
                      'Read the current page when you click it'
                    )
              )
            }
            const unsupported = describeUnsupportedBrowserExtensionFeatures(item.permissions, t)
            return (
              <li key={item.id} className="flex items-start gap-3 px-2 py-2.5">
                <Puzzle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 wrap-anywhere">
                  <p className="font-medium">{item.name}</p>
                  <p className="text-xs leading-4.25 text-muted-foreground">
                    {access.length
                      ? access.join(' · ')
                      : t('browserExtensions.install.noAccessSummary', 'No access to website data')}
                  </p>
                  {unsupported && <p className="text-xs text-status-warning-text">{unsupported}</p>}
                </div>
              </li>
            )
          })}
        </ul>
      </ImportBody>
      <DialogFooter variant="bar">
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          onClick={only ? back : () => void approve(false)}
        >
          {only
            ? t('browser.import.cancel', 'Cancel')
            : t('browser.import.extensions.skip', 'Skip extensions')}
        </Button>
        <Button type="button" size="sm" onClick={() => void approve(true)}>
          {only
            ? t('browser.import.extensions.installOnly', 'Install')
            : t('browser.import.extensions.installAndImport', 'Install and import')}
        </Button>
      </DialogFooter>
    </>
  )
}

// Drop abandoned selections before they queue more work on the desktop’s shared worker.
const installedPreviews = new PrioritySemaphore(1)
const PREVIEW_SLOT_TIMEOUT_MS = 60_000

async function previewInstalledBrowser(
  signal: AbortSignal,
  read: () => Promise<BrowserImportPreview>
) {
  const release = await installedPreviews.acquire(0, signal)
  // Bound the wait for the next selection without discarding a late result for the current one.
  const deadline = setTimeout(release, PREVIEW_SLOT_TIMEOUT_MS)
  try {
    signal.throwIfAborted()
    return await read()
  } finally {
    clearTimeout(deadline)
    release()
  }
}

function usePreview(source: BrowserImportSourceOption, api: BrowserImportSources['api']) {
  const [preview, setPreview] = useState<
    (BrowserImportPreview & Pick<BrowserImportFolderPreview, 'issue'>) | null
  >(null)
  const [version, setVersion] = useState(0)
  const { browserFamily, profileDirectory } = source
  const folder = browserFamily === 'folder'
  const enabled = api && browserFamily !== 'file' && !source.machine
  useEffect(() => {
    if (!enabled || !api) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const request = folder
      ? api.previewFolder(profileDirectory)
      : previewInstalledBrowser(signal, () => api.previewBrowser(browserFamily, profileDirectory))
    void request
      .then((result) => {
        if (!signal.aborted) {
          setPreview(result)
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setPreview(folder ? { issue: 'unreadable' } : {})
        }
      })
    return () => controller.abort()
  }, [api, enabled, browserFamily, profileDirectory, folder, version])
  return {
    preview: preview ?? {},
    pending: Boolean(enabled && !preview),
    retry: () => {
      setPreview(null)
      setVersion((v) => v + 1)
    }
  }
}

function availableCategories(
  source: BrowserImportSourceOption,
  preview: BrowserImportPreview,
  files: ImportFiles['files']
): BrowserDataImportSelection {
  const { available, browserFamily } = source
  return {
    history: Boolean(preview.historyCount ?? (browserFamily !== 'folder' && available.history)),
    extensions: Boolean(preview.extensions?.length),
    passwords: Boolean(files.passwords || (preview.passwordCount ?? available.passwords)),
    cookies: Boolean(files.cookies || (preview.siteCount ?? available.cookies))
  }
}

function Progress({
  importer,
  progress,
  description,
  remoteHostLabel,
  close,
  more
}: Pick<ReviewProps, 'importer' | 'close' | 'more'> & {
  progress: ImportProgress
  description: string
  remoteHostLabel: BrowserImportSources['remoteHostLabel']
}) {
  const t = useTranslate()
  const busy = Boolean(progress.active)
  return (
    <>
      <ImportHeader title={importResultTitle(progress, t)} description={description} busy={busy} />
      <ImportBody>
        <BrowserDataImportResultsCard
          results={progress.results}
          historyMergedCount={progress.historyMergedCount}
          progress={progress}
          onRetry={importer.retry}
          remoteHostLabel={remoteHostLabel}
        />
      </ImportBody>
      <DialogFooter
        variant="bar"
        className="[&>[data-slot=dialog-footer-start]]:-ml-2"
        start={
          !busy && (
            <Button type="button" variant="ghost-muted" size="sm" onClick={more}>
              {t('browser.import.more', 'Import more')}
            </Button>
          )
        }
      >
        {busy && importer.canStop && (
          <Button
            type="button"
            size="sm"
            data-import-focus
            variant="ghost-muted"
            disabled={progress.stopped}
            onClick={() => importer.stop('stop')}
          >
            {t('browser.import.stop', 'Stop')}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          data-import-focus={!busy || undefined}
          className="min-w-19"
          disabled={busy}
          onClick={close}
        >
          {t('browser.import.done', 'Done')}
        </Button>
      </DialogFooter>
    </>
  )
}

function AddExport({
  source,
  enabled,
  files,
  disabled,
  onSelected
}: Pick<ReviewProps, 'source' | 'files'> & {
  enabled: BrowserDataImportSelection
  disabled: boolean
  onSelected: (file: BrowserImportFile) => void
}) {
  const t = useTranslate()
  const { browserLabel, browserFamily } = source
  const fileKinds = files.kinds.filter((kind) => !source.available[kind] && !enabled[kind])
  if (browserFamily === 'file' || files.files.passwords || !fileKinds.length) {
    return null
  }
  return (
    <ImportNote icon={KeyRound}>
      {files.error ? (
        <span className="text-destructive" role="alert">
          {files.error}
        </span>
      ) : browserFamily === 'folder' ? (
        t('browser.import.folder.protected', 'Passwords and cookies can’t be read from a folder.')
      ) : fileKinds.includes('passwords') ? (
        t('browser.import.files.needCsv', '{{browser}} passwords need a CSV export.', {
          browser: browserLabel
        })
      ) : (
        t('browser.import.files.needJson', '{{browser}} cookies need a JSON file.', {
          browser: browserLabel
        })
      )}{' '}
      <Button
        type="button"
        size="inlineText"
        variant="link-underlined"
        disabled={disabled}
        className="whitespace-normal"
        onClick={() => void files.choose(fileKinds, onSelected)}
      >
        {files.error
          ? t('browser.import.files.another', 'Choose another file')
          : t('browser.import.files.add', 'Add an exported file')}
      </Button>
    </ImportNote>
  )
}

function reviewDescription({ source, destination }: ReviewProps, t: Translate): string {
  const { profileName, directoryLabel } = source
  const name =
    source.duplicateName && directoryLabel ? `${profileName} (${directoryLabel})` : profileName
  return name && name !== 'Default'
    ? t('browser.import.route', 'From {{name}} into {{destination}} in Orca', {
        name,
        destination
      })
    : t('browser.import.into', 'Into your {{destination}} profile in Orca', { destination })
}

export function BrowserDataImportReview(props: ReviewProps) {
  const { source, sources, siteScope, initial, files, importer, back, close, more } = props
  const t = useTranslate()
  const { progress, approval, preparing } = importer
  const { browserFamily, browserLabel } = source
  const { preview, pending, retry } = usePreview(source, sources.previewApi)
  const submit = useRef<HTMLButtonElement>(null)
  const focusAfterSelection = useRef(false)
  useLayoutEffect(() => {
    const button = submit.current
    if (preparing) {
      focusAfterSelection.current = true
      return
    }
    if (pending || files.busy || !button) {
      return
    }
    const title = button.closest('[role="dialog"]')?.querySelector('[data-slot="dialog-title"]')
    if (focusAfterSelection.current || document.activeElement === title) {
      focusAfterSelection.current = false
      button.focus({ preventScroll: true })
    }
  }, [pending, files.busy, files.files, preparing])
  const [selection, setSelection] = useState<BrowserDataImportSelection>(() => ({
    ...DEFAULT_BROWSER_IMPORT_SELECTION,
    ...initial,
    ...(browserFamily === 'file' ? source.available : {})
  }))
  const [excluded, setExcluded] = useState<string[]>([])
  const [showError, setShowError] = useState(false)
  if (approval) {
    return <Approval importer={importer} back={back} />
  }
  const description = reviewDescription(props, t)
  if (progress) {
    return (
      <Progress
        progress={progress}
        importer={importer}
        description={description}
        remoteHostLabel={sources.remoteHostLabel}
        close={close}
        more={more}
      />
    )
  }
  const enabled = effectiveImportCategories(
    availableCategories(source, preview, files.files),
    sources.policy
  )
  const excludedIds = new Set(selection.extensions ? excluded : [])
  const ids =
    selection.extensions && enabled.extensions
      ? (preview.extensions ?? []).map((ext) => ext.id).filter((id) => !excludedIds.has(id))
      : []
  const selected = effectiveImportCategories(
    { ...selection, extensions: selection.extensions && ids.length > 0 },
    enabled
  )
  const sites = siteScope.sites(selected.cookies && !files.files.cookies)
  const hasSelection = hasAnyCategorySelected(selected) && (sites === undefined || sites.length > 0)
  const issue = folderMessage(preview.issue, t)
  const disabled = pending || files.busy || preparing
  const any = hasAnyCategorySelected(enabled)
  const showChecklist = any || sources.blockedByPolicy
  return (
    <>
      <ImportHeader
        title={t('browser.import.from', 'Import from {{browser}}', { browser: browserLabel })}
        description={description}
        back={back}
      />
      <ImportBody>
        {showChecklist && (
          <BrowserDataImportCategoryList
            source={source}
            sources={sources}
            selection={selected}
            available={enabled}
            preview={preview}
            files={files.files}
            siteScope={siteScope}
            disabled={files.busy || preparing}
            chosenIds={ids}
            toggle={(key, checked) => {
              setShowError(false)
              if (key === 'extensions' && checked) {
                setExcluded([])
              }
              setSelection((prev) => ({ ...prev, [key]: checked }))
            }}
            toggleExtension={(id, checked) => {
              setShowError(false)
              setExcluded((prev) =>
                checked ? prev.filter((value) => value !== id) : [...prev, id]
              )
              if (!checked && ids.length === 1) {
                setSelection((prev) => ({ ...prev, extensions: false }))
              }
            }}
          />
        )}
        {!showChecklist && pending && (
          <p role="status" className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
            <LoadingSpinner className="size-4" />
            {t('browser.import.folder.reading', 'Checking this profile…')}
          </p>
        )}
        {(issue || (!pending && !showChecklist)) && (
          <div
            className="flex items-center justify-between gap-2 px-2 text-xs text-muted-foreground"
            role="status"
          >
            {issue ??
              t(
                'browser.import.unavailable',
                'There’s no data available to import for this profile.'
              )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={preparing || files.busy}
              onClick={preview.issue === 'expired' ? back : retry}
            >
              {t('browser.import.result.again', 'Try again')}
            </Button>
          </div>
        )}
        {showError && any && !hasSelection && (
          <p role="alert" className="pt-1 pr-2 pl-9 text-xs text-destructive">
            {sites?.length === 0
              ? t('browser.import.chooseSites', 'Choose at least one site.')
              : t('browser.import.chooseData', 'Choose something to import.')}
          </p>
        )}
        {sources.api && (
          <AddExport
            source={source}
            enabled={enabled}
            files={files}
            disabled={disabled}
            onSelected={(file) => {
              focusAfterSelection.current = true
              setSelection((prev) => ({ ...prev, [file.kind]: true }))
              setShowError(false)
            }}
          />
        )}
        {Object.values(files.files).map(
          (file) => selected[file.kind] && <ExportNote key={file.id} file={file} done={false} />
        )}
      </ImportBody>
      <DialogFooter variant="bar">
        <Button type="button" variant="ghost-muted" size="sm" disabled={files.busy} onClick={close}>
          {t('browser.import.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          size="sm"
          data-import-focus
          className="min-w-19"
          ref={submit}
          aria-busy={pending || preparing}
          disabled={disabled || !any}
          onClick={() => {
            if (!hasSelection) {
              setShowError(true)
              return
            }
            void importer.start({
              source,
              categories: selected,
              files: files.files,
              extensionIds: ids,
              sites
            })
          }}
        >
          {preparing && <LoadingSpinner className="size-3.5" />}
          {t('browser.import.submit', 'Import')}
        </Button>
      </DialogFooter>
    </>
  )
}
