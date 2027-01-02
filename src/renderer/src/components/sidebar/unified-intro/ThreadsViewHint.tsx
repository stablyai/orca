import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import {
  closeOutro,
  finishLauncherIntro,
  openUnifiedSidebarSetting,
  showIntroSaveError,
  showThreadsList
} from './launcher-intro'
import { OptionsButtonHint } from './OptionsButtonHint'
import { pressOnce } from './press-once'
import { useOutroTimeout } from './use-outro-timeout'

type HintProps = { anchorRef: React.RefObject<HTMLElement | null> }

/** After Try it, on the button that switches the list. Stays until answered. */
export function ThreadsViewHint({ anchorRef }: HintProps): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  function close(): void {
    finishLauncherIntro()
    focusOpenStartPage()
  }
  async function chooseThreads(): Promise<void> {
    setSaving(true)
    try {
      await showThreadsList()
      close()
    } catch {
      setSaving(false)
      showIntroSaveError()
    }
  }
  return (
    <OptionsButtonHint
      anchorRef={anchorRef}
      headingId="threads-view-hint-heading"
      title={t('sidebar.unified.intro.threadsTitle', 'New: Threads view')}
      body={t('sidebar.unified.intro.threadsBody', 'All your chats in one list.')}
      disabled={saving}
      onClose={close}
    >
      <Button
        type="button"
        variant="secondary"
        size="xs"
        className="mt-2.5"
        disabled={saving}
        {...keepPaneFocusPressProps}
        onClick={() => void chooseThreads()}
      >
        {t('sidebar.unified.intro.seeThreads', 'Show threads')}
      </Button>
    </OptionsButtonHint>
  )
}

/** Takes the answered hint's place with the way back. */
export function SwitchBackHint({ anchorRef }: HintProps): React.JSX.Element {
  const t = useTranslate()
  const { setHovered, setFocused } = useOutroTimeout()
  return (
    <OptionsButtonHint
      anchorRef={anchorRef}
      headingId="switch-back-hint-heading"
      title={t('sidebar.unified.intro.backTitle', 'Switch back anytime')}
      body={t('sidebar.unified.intro.settingPath', 'Settings › Experimental › Unified sidebar')}
      followsHint
      onClose={closeOutro}
      onHoveredChange={setHovered}
      onFocusChange={setFocused}
    >
      <Button
        type="button"
        variant="secondary"
        size="xs"
        className="mt-2.5"
        {...keepPaneFocusPressProps}
        onClick={pressOnce(() => {
          closeOutro()
          openUnifiedSidebarSetting()
        })}
      >
        {t('appRail.intro.openSettings', 'Open Settings')}
      </Button>
    </OptionsButtonHint>
  )
}
