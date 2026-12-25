import { useId } from 'react'
import { getReleaseChannelLabel } from '@/app-shell/updates/updater-message-copy'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEV_CHANNEL_PLATFORM_LABEL,
  RELEASE_CHANNELS,
  isChannelSupportedOnPlatform,
  type ReleaseChannel
} from '../../../../../shared/updater/release-channel'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

export function ReleaseChannelRow({
  activeChannel,
  runningChannel,
  platform,
  arch,
  onChannelChange
}: {
  activeChannel: ReleaseChannel
  /** Null until the running version is known, or when it isn't a release build. */
  runningChannel: ReleaseChannel | null
  platform: NodeJS.Platform
  arch: string | undefined
  onChannelChange: (channel: ReleaseChannel) => void
}): React.JSX.Element {
  const t = useTranslate()
  const channelLabelId = useId()
  const title = t('settings.about.channel.title', 'Channel')
  const platformLabel = t(
    'auto.components.settings.ReleaseChannelSection.devChannelPlatforms',
    DEV_CHANNEL_PLATFORM_LABEL
  )

  return (
    <div data-settings-row="" className="@container/channel-row">
      <div className="flex items-center justify-between gap-3 @max-[360px]/channel-row:flex-col @max-[360px]/channel-row:items-stretch @max-[360px]/channel-row:gap-2">
        <span id={channelLabelId} className="text-sm font-medium">
          {title}
        </span>
        <div className="shrink-0 @max-[360px]/channel-row:w-full @max-[360px]/channel-row:[&_[role=radiogroup]]:flex @max-[360px]/channel-row:[&_[role=radiogroup]]:w-full @max-[360px]/channel-row:[&_[role=radio]]:flex-1">
          <SettingsSegmentedControl
            value={activeChannel}
            onChange={onChannelChange}
            ariaLabelledBy={channelLabelId}
            size="sm"
            options={RELEASE_CHANNELS.map((channel) => {
              const supported = isChannelSupportedOnPlatform(channel, platform, arch)
              return {
                value: channel,
                label: getReleaseChannelLabel(channel, t),
                // Until the running channel is known, picking one can't tell "clear the override" from "pin this channel".
                disabled: runningChannel === null || !supported,
                tooltip: supported ? undefined : platformLabel
              }
            })}
          />
        </div>
      </div>
    </div>
  )
}
