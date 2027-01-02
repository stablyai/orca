import { useRouteHandoff } from '../navigation/route-handoff'
import { ListRow } from '../components/list/ListGroup'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  DEFAULT_BROWSER_DRAWING,
  DEFAULT_LINK_OPEN_MODE,
  loadBrowserDrawing,
  loadLinkOpenMode,
  saveBrowserDrawing,
  saveLinkOpenMode,
  type MobileBrowserDrawing,
  type MobileLinkOpenMode
} from '../storage/preferences'
import { SettingsNote, SettingsScreen, SettingsSection } from './settings-screen-frame'
import { useSavedBrowserPreference } from './use-saved-browser-preference'

function linkModeOptions(
  t: Translate
): { value: MobileLinkOpenMode; label: string; subtitle: string }[] {
  return [
    {
      value: 'ask',
      label: t('settings.browserSettingsScreen.askEachTime', 'Ask each time'),
      subtitle: t('settings.browserSettingsScreen.askHint', 'Pick a browser or copy the link')
    },
    {
      value: 'orca-browser',
      label: t('settings.browserSettingsScreen.desktopBrowser', 'Orca browser on your computer'),
      subtitle: t('settings.browserSettingsScreen.desktopHint', 'Streamed from your computer')
    },
    {
      value: 'phone-browser',
      label: t('settings.browserSettingsScreen.phoneBrowser', 'Phone browser'),
      subtitle: t('settings.browserSettingsScreen.phoneHint', 'Safari, Chrome or another app')
    }
  ]
}

function drawingOptions(
  t: Translate
): { value: MobileBrowserDrawing; label: string; subtitle: string }[] {
  return [
    {
      value: 'stream',
      label: t('settings.browserSettingsScreen.streamDrawing', 'Stream from the host'),
      subtitle: t(
        'settings.browserSettingsScreen.streamDrawingDescription',
        "Show pictures of the desktop's browser; the phone button still draws a tab here."
      )
    },
    {
      value: 'host',
      label: t('settings.browserSettingsScreen.hostDrawing', 'Draw on the phone, through the host'),
      subtitle: t(
        'settings.browserSettingsScreen.hostNetworkDescription',
        'Traffic goes out from your paired desktop, using its network and proxy settings.'
      )
    },
    {
      value: 'phone',
      label: t('settings.browserSettingsScreen.phoneDrawing', 'Draw on the phone, on its network'),
      subtitle: t(
        'settings.browserSettingsScreen.phoneNetworkDescription',
        'Traffic goes out from this phone, like any app on it.'
      )
    }
  ]
}

export default function BrowserSettingsScreen({
  onBack
}: {
  onBack?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const linkMode = useSavedBrowserPreference(
    loadLinkOpenMode,
    saveLinkOpenMode,
    DEFAULT_LINK_OPEN_MODE
  )
  const drawing = useSavedBrowserPreference(
    loadBrowserDrawing,
    saveBrowserDrawing,
    DEFAULT_BROWSER_DRAWING
  )
  const error = linkMode.error ?? drawing.error

  const errorNote = error ? (
    <SettingsNote error>
      {error === 'load'
        ? t(
            'settings.browserSettingsScreen.loadFailed',
            'Could not load browser preferences. Try again.'
          )
        : t(
            'settings.browserSettingsScreen.saveFailed',
            'Could not save browser preferences. Try again.'
          )}
    </SettingsNote>
  ) : null

  return (
    <SettingsScreen
      title={t('settings.browserSettingsScreen.title', 'Browser')}
      onBack={onBack ?? (() => router.back())}
    >
      <SettingsSection
        first
        radioGroup
        title={t('settings.browserSettingsScreen.openLinks', 'Open links')}
      >
        {linkModeOptions(t).map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            subtitle={option.subtitle}
            selected={linkMode.value === option.value}
            onPress={() => linkMode.select(option.value)}
          />
        ))}
      </SettingsSection>
      <SettingsSection
        radioGroup
        title={t('settings.browserSettingsScreen.showTabs', 'Show tabs')}
        footer={
          <>
            <SettingsNote>
              {t(
                'settings.browserSettingsScreen.tabsDescription',
                'Choose how browser tabs show on the phone, and the network pages drawn here use.'
              )}
            </SettingsNote>
            {errorNote}
          </>
        }
      >
        {drawingOptions(t).map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            subtitle={option.subtitle}
            selected={drawing.value === option.value}
            onPress={() => drawing.select(option.value)}
          />
        ))}
      </SettingsSection>
    </SettingsScreen>
  )
}
