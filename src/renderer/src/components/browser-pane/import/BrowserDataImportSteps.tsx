import { useState } from 'react'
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
import { useBrowserImportSources } from './use-browser-import-sources'
import { BrowserDataImportSourceSelect, DetectedProfiles } from './BrowserDataImportSourceSelect'
import { moveSourceFocus } from './BrowserImportLayout'

import { BrowserDataImportFolder } from './BrowserDataImportFolder'
import { useBrowserImportFolder } from './use-browser-import-folder'

export function BrowserDataImportSteps(props: BrowserDataImportDialogProps) {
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
  const file =
    files.kinds.length > 0 ? (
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
  function startAgain() {
    importer.reset()
    folder.edit('')
    files.reset()
    setSource(null)
    setGroup(null)
    setLocating(false)
    setInitial(undefined)
  }
  function back() {
    if (importer.approval || importer.preparing) {
      importer.stop('back')
      return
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
        size="form"
        surface="security"
        density="step"
        className="max-w-[min(480px,calc(100%-1rem))]"
        showCloseButton={false}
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
            more={startAgain}
          />
        ) : locating || first ? (
          <BrowserDataImportFolder
            folder={folder}
            first={first}
            disabled={files.busy}
            initial={initial}
            select={(profile) => {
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
              setScrollTop(0)
              setInitial(choice.family)
              if (choice.profiles.length > 1) {
                setGroup(choice)
              } else {
                setSource(choice.profiles[0])
              }
            }}
            error={files.error}
            destination="Into your Default profile in Orca"
            locate={() => setLocating(true)}
            file={file}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
