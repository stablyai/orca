import { Button } from '@/components/ui/button'
import { IntroCardFrame } from '@/components/ui/IntroCardFrame'
import { useTranslate } from '@/i18n/use-translate'
import { closeOutro, openUnifiedSidebarSetting } from './launcher-intro'
import { useOutroTimeout } from './use-outro-timeout'

const HEADING_ID = 'unified-sidebar-outro-heading'

/** The way back after trying it, in the spot the offer was in. */
export function UnifiedSidebarOutroCard(): React.JSX.Element {
  const t = useTranslate()
  const { setHovered, setFocused } = useOutroTimeout()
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
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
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
