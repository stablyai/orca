import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { IntroCardFrame } from './IntroCardFrame'
import { closeOutro, openUnifiedSidebarSetting } from './launcher-intro'

const HEADING_ID = 'unified-sidebar-outro-heading'
const SHOWN_MS = 10_000

/** Where to change the answer later, in the spot the offer was in. */
export function UnifiedSidebarOutroCard(): React.JSX.Element {
  const t = useTranslate()
  // The setting can change after the answer, before this card is seen.
  const on = useAppStoreKey('settings', (settings) => settings?.experimentalUnifiedSidebar === true)
  const [held, setHeld] = useState(false)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (held || focused) {
      return
    }
    const timer = window.setTimeout(closeOutro, SHOWN_MS)
    return () => window.clearTimeout(timer)
  }, [held, focused])
  return (
    <IntroCardFrame
      compact
      headingId={HEADING_ID}
      closeLabel={t('sidebar.unified.intro.close', 'Close')}
      onClose={closeOutro}
      onFocusChange={setFocused}
    >
      <div
        role="status"
        className="px-3.5 py-3"
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={() => setHeld(false)}
      >
        <h2 id={HEADING_ID} className="text-sm leading-snug font-semibold">
          {on
            ? t('sidebar.unified.intro.backTitle', 'Switch back anytime')
            : t('sidebar.unified.intro.laterTitle', 'Try Threads view anytime')}
        </h2>
        <p className="mt-0.5 text-xs leading-relaxed text-(--notice-description)">
          {t('sidebar.unified.intro.settingPath', 'Settings › Experimental › Unified sidebar')}
        </p>
        <div className="mt-2.5 flex">
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              closeOutro()
              openUnifiedSidebarSetting()
            }}
          >
            {t('appRail.intro.openSettings', 'Open Settings')}
          </Button>
        </div>
      </div>
    </IntroCardFrame>
  )
}
