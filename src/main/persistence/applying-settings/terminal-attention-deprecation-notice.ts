import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type TerminalAttentionDeprecationNoticeSettings = Pick<
  GlobalSettings,
  'terminalAttentionDeprecationNotice'
>

/**
 * Queues the one-time deprecation notice for profiles that had opted into the retired Terminal
 * attention experiment. Reads the raw saved settings, before stripRetiredGlobalSettings drops the
 * legacy key; once queued or shown, the marker keeps a stale legacy key from queuing it again.
 */
export function migrateTerminalAttentionDeprecationNotice(
  settings: unknown
): Partial<TerminalAttentionDeprecationNoticeSettings> {
  if (
    typeof settings !== 'object' ||
    settings === null ||
    !('experimentalTerminalAttention' in settings) ||
    settings.experimentalTerminalAttention !== true ||
    ('terminalAttentionDeprecationNotice' in settings &&
      settings.terminalAttentionDeprecationNotice !== undefined)
  ) {
    return {}
  }
  return { terminalAttentionDeprecationNotice: 'notice-pending' }
}
