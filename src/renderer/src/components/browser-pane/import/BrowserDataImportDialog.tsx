import { useLayoutEffect, useRef, useState } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getBrowserProfileHostId } from '@/store/slices/browser/hosts/browser-host-state'
import { pageCookieImportHostId } from '@/store/slices/browser/profiles/browser-page-cookie-import-route'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '#shared/browser/import/browser-data-import-types'
import type {
  BrowserImportDestinationRoute,
  BrowserImportGroup,
  BrowserImportSourceOption,
  DetectedImportBrowser
} from '@/lib/browser/cookies/browser-data-import-model'
import { useBrowserCookieImportSiteScope } from './browser-cookie-import-site-scope'
import { BrowserDataImportFolder } from './BrowserDataImportFolder'
import { ExportedFileRow, useBrowserImportFiles } from './BrowserDataImportFiles'
import { BrowserDataImportSourceSelect, DetectedProfiles } from './BrowserDataImportSourceSelect'
import { BrowserDataImportReview } from './BrowserDataImportReview'
import { moveSourceFocus } from './BrowserImportLayout'
import { browserImportTargetKey, useBrowserImportSources } from './use-browser-import-sources'
import { useBrowserImportFolder } from './use-browser-import-folder'
import { fileSource, useBrowserDataImport } from './use-browser-data-import'

export type BrowserDataImportDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  profileId: string
  /** Omit in Settings callers to read `detectedBrowsers` from the store only while open. */
  detectedBrowsers?: readonly DetectedImportBrowser[]
  detectedBrowsersLoaded?: boolean
  /** Resolves false when the search failed and there is no list to show. */
  onFetchDetectedBrowsers?: () => Promise<boolean>
  pageRoute?: BrowserPageCookieImportRoute
  /** Reads the opening page's site (registrable domain) once, offered as "only this site". */
  readPageSite?: () => string | null
  destinationRoute?: BrowserImportDestinationRoute
  initialCategories?: Partial<BrowserDataImportSelection>
  onCompleted?: (results: BrowserDataImportCategoryResults) => void
  /** Explicit connected element to focus when the dialog closes (for menu-item openers that unmount). */
  returnFocusRef?: React.RefObject<HTMLElement | null>
}

/** Returns null while closed so tabs, new-tab hints, and profile rows carry zero idle dialog cost. */
export function BrowserDataImportDialog(
  props: BrowserDataImportDialogProps
): React.JSX.Element | null {
  return props.open ? (
    <BrowserDataImportDialogOpen key={browserImportTargetKey(props)} {...props} />
  ) : null
}

type Chooser =
  | { kind: 'start'; initial?: string }
  | { kind: 'folder'; initial?: string }
  | { kind: 'profiles'; group: BrowserImportGroup; scrollTop: number; initial?: string }

function focusStep(dialog: HTMLElement): void {
  const target =
    dialog.querySelector<HTMLElement>('[data-import-focus]:not(:disabled)') ??
    dialog.querySelector<HTMLElement>('[data-slot="dialog-title"]')
  target?.focus({ preventScroll: true })
  target?.closest('[data-import-row]')?.scrollIntoView({ block: 'nearest' })
}

const STEP_EASING = 'cubic-bezier(.23,1,.32,1)'
const RESIZE_TIMING = { duration: 200, easing: STEP_EASING }

function animateDialogSize(dialog: HTMLElement, content: HTMLElement) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let from = dialog.offsetHeight
  let to = from
  let frame: Animation | undefined
  let body: Animation | undefined
  const cancel = () => {
    frame?.cancel()
    body?.cancel()
  }
  const observer = new ResizeObserver(() => {
    const next = dialog.offsetHeight
    if (next === to) {
      return
    }
    // A preview can arrive mid-transition. Resume from the visible size.
    const progress = frame?.effect?.getComputedTiming().progress ?? 1
    from += (to - from) * progress
    to = next
    cancel()
    if (motion.matches || !from || !to) {
      return
    }
    const ratio = from / to
    frame = dialog.animate({ scale: [`1 ${ratio}`, '1 1'] }, RESIZE_TIMING)
    // Sample the inverse curve so the text stays at its natural size throughout the resize.
    const inverse = Array.from(
      { length: 33 },
      (_, i) => `1 ${1 / (ratio + (1 - ratio) * (i / 32))}`
    )
    body = content.animate({ scale: inverse }, RESIZE_TIMING)
  })
  observer.observe(dialog)
  motion.addEventListener('change', cancel)
  return () => {
    observer.disconnect()
    motion.removeEventListener('change', cancel)
    cancel()
  }
}

function ImportView({ step, children }: { step: string; children: React.ReactNode }) {
  const view = useRef<HTMLDivElement>(null)
  const previous = useRef(step)

  useLayoutEffect(() => {
    const content = view.current
    const dialog = content?.parentElement
    if (!content || !dialog) {
      return
    }
    return animateDialogSize(dialog, content)
  }, [])

  useLayoutEffect(() => {
    const content = view.current
    const before = previous.current
    previous.current = step
    if (!content || before === step) {
      return
    }
    focusStep(content)
    if (
      step === 'results' ||
      step === 'running' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const back =
      step === 'start' ||
      (before === 'review' && (step === 'profiles' || step === 'folder')) ||
      before === 'approval'
    const animation = content.animate(
      [
        { opacity: 0, transform: `translateX(${back ? -10 : 10}px)` },
        { opacity: 1, transform: 'none' }
      ],
      { duration: 180, easing: STEP_EASING }
    )
    return () => animation.cancel()
  }, [step])

  return (
    <div
      ref={view}
      className="grid max-h-[calc(100dvh-3rem-2px)] origin-top grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto]"
    >
      {children}
    </div>
  )
}

function BrowserDataImportDialogOpen(props: BrowserDataImportDialogProps) {
  const t = useTranslate()
  const { profileId, pageRoute, onOpenChange, returnFocusRef } = props
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )
  const hostId = pageCookieImportHostId(pageRoute)
  const label = useAppStoreFields(
    ['browserSessionProfiles', 'browserSessionProfilesByHostId'],
    (state) => {
      const profiles = hostId
        ? state.browserSessionProfilesByHostId[getBrowserProfileHostId(hostId)]
        : state.browserSessionProfiles
      return profiles?.find((profile) => profile.id === profileId)?.label
    }
  )
  const destination = translateBrowserSessionProfileLabel(label, profileId, t)
  const sources = useBrowserImportSources(props)
  const { api, groups, detectedBrowsersLoaded } = sources
  const [page, setPage] = useState<Chooser>({ kind: 'start' })
  const [source, setSource] = useState<BrowserImportSourceOption | null>(null)
  const [error, setError] = useState<string | null>(null)
  const locate = () => setPage({ kind: 'folder' })
  const folder = useBrowserImportFolder(api, profileId, locate)
  const files = useBrowserImportFiles(props, sources)
  const siteScope = useBrowserCookieImportSiteScope(props.readPageSite, source?.key ?? null)
  const importer = useBrowserDataImport(props, sources, (message) => {
    setSource(null)
    setPage({ kind: 'start' })
    setError(message)
    void sources.searchForBrowsers()
  })
  const { progress, approval } = importer
  const noBrowsers = Boolean(api && detectedBrowsersLoaded && !groups.length)
  const chooser: Chooser =
    page.kind === 'start' && noBrowsers ? { kind: 'folder', initial: page.initial } : page
  const busy = Boolean(progress?.active && !approval) || files.busy || folder.pending === 'browse'
  const progressStep = progress?.active ? 'running' : 'results'
  const choiceStep = source ? 'review' : chooser.kind
  const step = approval ? 'approval' : progress ? progressStep : choiceStep
  const close = () => onOpenChange(false)

  function startAgain() {
    importer.reset()
    folder.edit('')
    files.reset()
    setSource(null)
    setError(null)
    setPage({ kind: 'start' })
  }
  function back() {
    if (files.busy || folder.pending === 'browse') {
      return
    }
    if (approval || importer.preparing) {
      importer.stop('back')
    } else if (source) {
      files.reset()
      setSource(null)
    } else {
      folder.edit('')
      files.reset()
      setPage({
        kind: 'start',
        initial: chooser.kind === 'profiles' ? chooser.group.key : 'folder'
      })
    }
  }
  const hasParent = chooser.kind === 'profiles' || (chooser.kind === 'folder' && !noBrowsers)
  const canBack = Boolean(approval || (!progress && (source || hasParent)))

  function chooseBrowser(group: BrowserImportGroup) {
    files.reset()
    setError(null)
    if (group.profiles.length > 1) {
      setPage({ kind: 'profiles', group, scrollTop: 0 })
    } else {
      setPage({ kind: 'start', initial: group.key })
      setSource(group.profiles[0])
    }
  }
  const file =
    files.kinds.length > 0 || files.error ? (
      <ExportedFileRow
        files={files}
        initial={chooser.initial === 'file'}
        disabled={busy || Boolean(folder.pending)}
        onChoose={() =>
          void files.choose(files.kinds, (selected) => {
            setError(null)
            setPage({ kind: 'start', initial: 'file' })
            setSource(fileSource(selected))
          })
        }
      />
    ) : null

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          close()
        }
      }}
    >
      <DialogContent
        size="form"
        surface="security"
        density="step"
        className="max-w-[min(480px,calc(100%-1rem))]"
        data-testid="browser-data-import-dialog"
        busy={busy}
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          if (event.target instanceof HTMLElement) {
            event.preventDefault()
            focusStep(event.target)
          }
        }}
        onInteractOutside={preventOutsideDismissWhenDirty(
          () => step !== 'results' && folder.path.trim() !== ''
        )}
        onEscapeKeyDown={(event) => {
          if (canBack) {
            event.preventDefault()
            back()
          }
        }}
        onKeyDown={moveSourceFocus}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current?.isConnected
            ? returnFocusRef.current
            : opener?.isConnected
              ? opener
              : null
          if (target) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        <ImportView step={step}>
          {source ? (
            <BrowserDataImportReview
              key={source.key}
              source={source}
              sources={sources}
              files={files}
              importer={importer}
              siteScope={siteScope}
              initial={props.initialCategories}
              destination={destination}
              back={back}
              close={close}
              more={startAgain}
            />
          ) : chooser.kind === 'profiles' ? (
            <DetectedProfiles
              group={chooser.group}
              remoteHostLabel={sources.remoteHostLabel}
              initial={chooser.initial}
              scrollTop={chooser.scrollTop}
              back={back}
              choose={(profile, scrollTop) => {
                setPage({ ...chooser, scrollTop, initial: profile.key })
                setSource(profile)
              }}
            />
          ) : chooser.kind === 'folder' ? (
            <BrowserDataImportFolder
              folder={folder}
              first={noBrowsers}
              disabled={files.busy}
              initial={chooser.initial}
              select={(profile) => {
                files.reset()
                setPage({ ...chooser, initial: profile.key })
                setSource(profile)
              }}
              file={file}
              back={back}
            />
          ) : (
            <BrowserDataImportSourceSelect
              sources={sources}
              initial={chooser.initial}
              disabled={busy}
              choose={chooseBrowser}
              error={error}
              destination={t('browser.import.into', 'Into your {{destination}} profile in Orca', {
                destination
              })}
              locate={() => {
                files.reset()
                setError(null)
                locate()
              }}
              file={file}
            />
          )}
        </ImportView>
      </DialogContent>
    </Dialog>
  )
}
