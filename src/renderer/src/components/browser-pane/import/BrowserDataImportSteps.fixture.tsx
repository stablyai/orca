import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserDataImportResultsCard, importResultTitle } from './BrowserDataImportResultsCard'
import { ExportedFileRow, ExportNote, useBrowserImportFiles } from './BrowserDataImportFiles'
import { fileSource, useBrowserDataImport } from './use-browser-data-import'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import type {
  BrowserImportGroup,
  BrowserImportSourceOption
} from '@/lib/browser/cookies/browser-data-import-model'
import { useBrowserImportSources } from './use-browser-import-sources'
import { BrowserDataImportPicker, DetectedProfiles } from './BrowserDataImportPicker'
import { ImportHeader, moveSourceFocus } from './BrowserImportLayout'
import { SEEDED_BROWSERS, chrome, setupImportExample } from './browser-import-fixtures'

import { BrowserDataImportFolder } from './BrowserDataImportFolder'
import { useBrowserImportFolder } from './use-browser-import-folder'

function Picker({ many = false }: { many?: boolean }) {
  const t = useTranslate()
  const [open, setOpen] = useState(true)
  const [group, setGroup] = useState<BrowserImportGroup | null>(null)
  const [source, setSource] = useState<BrowserImportSourceOption | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [initial, setInitial] = useState<string>()
  const props = {
    open,
    onOpenChange: setOpen,
    profileId: 'default',
    detectedBrowsers: many ? [chrome(8)] : SEEDED_BROWSERS,
    detectedBrowsersLoaded: true,
    onFetchDetectedBrowsers: () => {}
  }
  const sources = useBrowserImportSources(props)
  const folder = useBrowserImportFolder(sources.api, props.profileId)
  const [locating, setLocating] = useState(false)
  const files = useBrowserImportFiles(props, sources)
  const importer = useBrowserDataImport(props, sources, () => setSource(null))
  const selectedFile = files.files.passwords ?? files.files.cookies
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
  const dialog = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const target = dialog.current?.querySelector<HTMLElement>('[data-import-focus]:enabled')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [source, group, locating])
  function back() {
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
        onKeyDown={moveSourceFocus}
        onEscapeKeyDown={(event) => {
          if (source || group || locating) {
            event.preventDefault()
            back()
          }
        }}
      >
        {source ? (
          <>
            <ImportHeader
              title={
                importer.progress ? importResultTitle(importer.progress, t) : source.browserLabel
              }
              description={source.profileName}
              back={back}
            />
            {importer.progress ? (
              <BrowserDataImportResultsCard
                results={importer.progress.results}
                historyMergedCount={importer.progress.historyMergedCount}
                progress={importer.progress}
                onRetry={importer.retry}
              />
            ) : (
              selectedFile && (
                <div className="px-5 pb-4">
                  <ExportNote file={selectedFile} done={false} />
                  <Button
                    onClick={() =>
                      void importer.start({
                        categories: source.available,
                        source,
                        files: files.files,
                        sites: undefined,
                        extensionIds: []
                      })
                    }
                  >
                    Import
                  </Button>
                </div>
              )
            )}
          </>
        ) : locating ? (
          <BrowserDataImportFolder
            folder={folder}
            first={false}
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
          <BrowserDataImportPicker
            sources={sources}
            initial={initial}
            disabled={files.busy}
            choose={(choice) => {
              setScrollTop(0)
              setInitial(choice.profiles.length > 1 ? undefined : choice.family)
              if (choice.profiles.length > 1) {
                setGroup(choice)
              } else {
                setSource(choice.profiles[0])
              }
            }}
            error={files.error}
            destination="Into your Default profile in Orca"
            locate={() => {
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

export const detected = defineFixture({
  width: 560,
  setup: setupImportExample,
  render: () => <Picker />
})
export const longList = defineFixture({
  ...detected,
  render: () => <Picker many />,
  interact: (frame) => {
    frame.ownerDocument.querySelector<HTMLButtonElement>('[data-import-row]')?.click()
  }
})
