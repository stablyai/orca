import { useEffect } from 'react'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { UiLanguage } from '../../../../../shared/i18n/ui-language'
import { Toaster } from '@/components/ui/sonner'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  dismissLinkPreferenceNotice,
  showLinkPreferenceNotice,
  type LinkPreferenceNoticeKind
} from './link-preference-notice'

function Notice({
  notice,
  language
}: {
  notice: LinkPreferenceNoticeKind
  language?: UiLanguage
}): React.JSX.Element {
  useEffect(() => {
    let cancelled = false
    // The title is read when shown, so switch language first.
    void (language ? setRendererUiLanguage(language) : Promise.resolve()).then(() => {
      if (!cancelled) {
        showLinkPreferenceNotice(notice)
      }
    })
    return () => {
      cancelled = true
      dismissLinkPreferenceNotice()
    }
  }, [notice, language])
  return (
    <>
      <div className="h-[120px]" />
      <Toaster toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

const notice = (
  kind: LinkPreferenceNoticeKind,
  language?: UiLanguage
): ReturnType<typeof defineFixture> =>
  defineFixture({
    // The toast is min(26rem, 100vw - 2rem) wide, so this checks the narrowest 340px toast.
    width: 372,
    render: () => <Notice notice={kind} {...(language ? { language } : {})} />,
    // A localized notice shows only after its catalog loads; capture waits for it.
    interact: waitForNotice
  })

async function waitForNotice(frame: HTMLElement): Promise<void> {
  for (let waited = 0; !frame.querySelector('[data-sonner-toast]'); waited += 20) {
    if (waited >= 5_000) {
      throw new Error('The link preference notice did not render.')
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export const savedSystem = notice({ kind: 'saved', openLinksInApp: false })
export const savedOrca = notice({ kind: 'saved', openLinksInApp: true })
export const failed = notice({ kind: 'failed' })
export const unknown = notice({ kind: 'unknown' })
export const unknownGerman = notice({ kind: 'unknown' }, 'de')
export const unknownRussian = notice({ kind: 'unknown' }, 'ru')
