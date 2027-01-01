import { useLayoutEffect, useRef, useState } from 'react'
import type { BrowserDataImportDialogProps } from './BrowserDataImportDialog'
import { BrowserDataImportReview } from './BrowserDataImportReview'
import { useBrowserCookieImportSiteScope } from './browser-cookie-import-site-scope'
import { ExportedFileRow, useBrowserImportFiles } from './BrowserDataImportFiles'
import { fileSource, useBrowserDataImport } from './use-browser-data-import'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import type {
  BrowserImportGroup,
  BrowserImportSourceOption
} from '@/lib/browser/cookies/browser-data-import-model'
import { browserImportTargetKey, useBrowserImportSources } from './use-browser-import-sources'
import { BrowserDataImportSourceSelect, DetectedProfiles } from './BrowserDataImportSourceSelect'
import { moveSourceFocus } from './BrowserImportLayout'

import { BrowserDataImportFolder } from './BrowserDataImportFolder'
import { useBrowserImportFolder } from './use-browser-import-folder'

export function BrowserDataImportSteps(props: BrowserDataImportDialogProps) {
  const [run, setRun] = useState(0)
  const key = `${run}:${browserImportTargetKey(props)}`
  return props.open ? <OpenSteps key={key} {...props} more={() => setRun(run + 1)} /> : null
}

function OpenSteps(props: BrowserDataImportDialogProps & { more: () => void }) {
  const { open, onOpenChange: setOpen } = props
  const [group, setGroup] = useState<BrowserImportGroup | null>(null)
  const [source, setSource] = useState<BrowserImportSourceOption | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [initial, setInitial] = useState<string>()
  const sources = useBrowserImportSources(props)
  const folder = useBrowserImportFolder(sources.api, props.profileId)
  const [locating, setLocating] = useState(false)
  const first = Boolean(sources.api && sources.detectedBrowsersLoaded && !sources.groups.length)
  const files = useBrowserImportFiles(props, sources)
  const siteScope = useBrowserCookieImportSiteScope(props.readPageSite, source?.key ?? null)
  const importer = useBrowserDataImport(props, sources, () => setSource(null))
  const { progress, approval } = importer
  const file =
    files.kinds.length > 0 || files.error ? (
      <ExportedFileRow
        files={files}
        initial={initial === 'file'}
        disabled={files.busy || Boolean(folder.pending)}
        onChoose={() =>
          void files.choose(files.kinds, (selected) => {
            setInitial('file')
            setSource(fileSource(selected))
          })
        }
      />
    ) : null
  const dialog = useRef<HTMLDivElement>(null)
  function focusStep(event?: Event) {
    event?.preventDefault()
    const target =
      dialog.current?.querySelector<HTMLElement>('[data-import-focus]:enabled') ??
      dialog.current?.querySelector<HTMLElement>('[data-import-row]:enabled') ??
      dialog.current?.querySelector<HTMLElement>('[data-slot="dialog-title"]')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }
  useLayoutEffect(focusStep, [source, group, locating, first, approval, progress?.active])
  function back() {
    if (approval || importer.preparing) {
      return importer.stop('back')
    }
    if (importer.progress?.active || files.busy) {
      return
    }
    files.reset()
    importer.reset()
    if (source) {
      setSource(null)
    } else if (locating) {
      setInitial('folder')
      setLocating(false)
      folder.edit('')
    } else {
      setInitial(group?.family)
      setGroup(null)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        ref={dialog}
        size="form"
        surface="security"
        density="step"
        className="max-w-[min(480px,calc(100%-1rem))]"
        showCloseButton={false}
        busy={Boolean(progress?.active && !approval) || files.busy || folder.pending === 'browse'}
        onOpenAutoFocus={focusStep}
        onKeyDown={moveSourceFocus}
        onEscapeKeyDown={(event) => {
          if (source || group || locating) {
            event.preventDefault()
            back()
          }
        }}
      >
        {source ? (
          <BrowserDataImportReview
            key={source.key}
            source={source}
            sources={sources}
            files={files}
            importer={importer}
            siteScope={siteScope}
            destination="Default"
            back={back}
            close={() => setOpen(false)}
            more={props.more}
          />
        ) : locating || first ? (
          <BrowserDataImportFolder
            folder={folder}
            first={first}
            disabled={files.busy}
            initial={initial}
            select={(profile) => {
              files.reset()
              setInitial(profile.key)
              setSource(profile)
            }}
            file={file}
            back={back}
          />
        ) : group ? (
          <DetectedProfiles
            group={group}
            initial={initial}
            scrollTop={scrollTop}
            back={back}
            choose={(profile, top) => {
              setScrollTop(top)
              setInitial(profile.key)
              setSource(profile)
            }}
          />
        ) : (
          <BrowserDataImportSourceSelect
            sources={sources}
            initial={initial}
            disabled={files.busy}
            choose={(choice) => {
              files.reset()
              setScrollTop(0)
              setInitial(choice.family)
              if (choice.profiles.length > 1) {
                setGroup(choice)
              } else {
                setSource(choice.profiles[0])
              }
            }}
            error={null}
            destination="Into your Default profile in Orca"
            locate={() => {
              files.reset()
              setInitial(undefined)
              setLocating(true)
            }}
            file={file}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
