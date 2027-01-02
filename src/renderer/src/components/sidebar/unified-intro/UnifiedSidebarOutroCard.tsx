import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { IntroCardFrame } from '@/components/ui/IntroCardFrame'
import { closeOutro, openUnifiedSidebarSetting } from './launcher-intro'

const HEADING_ID = 'unified-sidebar-outro-heading'
const SHOWN_MS = 10_000

/** The way back after trying it, in the spot the offer was in. */
export function UnifiedSidebarOutroCard(): React.JSX.Element {
  const t = useTranslate()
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
          {t('sidebar.unified.intro.backTitle', 'Switch back anytime')}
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
