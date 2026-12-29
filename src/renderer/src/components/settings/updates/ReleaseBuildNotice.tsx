import { getReleaseChannelLabel } from '@/app-shell/updates/updater-message-copy'
import { useTranslate } from '@/i18n/use-translate'
import type { ReleaseChannel } from '../../../../../shared/updater/release-channel'

/** The one line under the build picker: what failed, else how to install, else the unvetted-build warning. */
export function ReleaseBuildNotice({
  errorText,
  manualInstallChannel,
  switchable
}: {
  errorText: string | null
  /** Set when the selected build's channel can only be entered with its installer. */
  manualInstallChannel: ReleaseChannel | null
  switchable: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (errorText) {
    return (
      <p title={errorText} className="mt-2 truncate text-settings-detail text-destructive">
        {errorText}
      </p>
    )
  }
  if (manualInstallChannel) {
    return (
      <p className="mt-2 text-settings-detail text-muted-foreground">
        {t(
          'auto.components.settings.ReleaseChannelSection.manualInstallHint',
          '{{value0}} builds are unsigned on Windows, so the in-app updater cannot install one over a signed build. Run the downloaded installer once — Windows will warn about an unknown publisher — and every later switch, including back to {{stable}}, works from here.',
          {
            value0: getReleaseChannelLabel(manualInstallChannel, t),
            stable: getReleaseChannelLabel('stable', t)
          }
        )}
      </p>
    )
  }
  if (!switchable) {
    return null
  }
  const unvettedWarning = t(
    'settings.about.channel.unvetted',
    'Unvetted builds can break. Downgrades allowed.'
  )
  return (
    <p title={unvettedWarning} className="mt-2 truncate text-settings-detail text-muted-foreground">
      {unvettedWarning}
    </p>
  )
}
