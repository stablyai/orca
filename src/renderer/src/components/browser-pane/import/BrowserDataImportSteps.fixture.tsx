import { useLayoutEffect, useRef, useState } from 'react'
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
  const dialog = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const target = dialog.current?.querySelector<HTMLElement>('[data-import-focus]:enabled')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [source, group, locating])
  function back() {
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
          <ImportHeader title={source.browserLabel} description={source.profileName} back={back} />
        ) : locating ? (
          <BrowserDataImportFolder
            folder={folder}
            first={false}
            disabled={false}
            initial={initial}
            select={(profile) => {
              setInitial(profile.key)
              setSource(profile)
            }}
            file={null}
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
            disabled={false}
            choose={(choice) => {
              setScrollTop(0)
              setInitial(choice.profiles.length > 1 ? undefined : choice.family)
              if (choice.profiles.length > 1) {
                setGroup(choice)
              } else {
                setSource(choice.profiles[0])
              }
            }}
            error={null}
            destination="Into your Default profile in Orca"
            locate={() => {
              setInitial(undefined)
              setLocating(true)
            }}
            file={null}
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
