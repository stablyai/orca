import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'

type CardStyleSettings = Pick<
  Partial<GlobalSettings>,
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'worktreeCardStyleInSettings'
  | 'worktreeCardDetailsRow'
  | 'compactWorktreeCards'
>

/** Mirror card preferences and remember whether this host accepts newer card-style fields. */
export function read(
  host: CardStyleSettings,
  environmentId: string,
  environmentStillActive: boolean
): CardStyleSettings {
  if (environmentStillActive) {
    webRuntimeState.worktreeCardDetailsRowRuntimeEnvironmentId =
      typeof host.worktreeCardDetailsRow === 'boolean' ? environmentId : null
    webRuntimeState.worktreeCardV2RuntimeEnvironmentId =
      typeof host.experimentalWorktreeCardV2 === 'boolean' ? environmentId : null
  }
  return {
    ...(environmentStillActive && typeof host.worktreeCardDetailsRow === 'boolean'
      ? { worktreeCardDetailsRow: host.worktreeCardDetailsRow }
      : {}),
    ...(typeof host.compactWorktreeCards === 'boolean'
      ? { compactWorktreeCards: host.compactWorktreeCards }
      : {}),
    ...(typeof host.experimentalNewWorktreeCardStyle === 'boolean'
      ? { experimentalNewWorktreeCardStyle: host.experimentalNewWorktreeCardStyle }
      : {}),
    ...(environmentStillActive && typeof host.experimentalWorktreeCardV2 === 'boolean'
      ? { experimentalWorktreeCardV2: host.experimentalWorktreeCardV2 }
      : {}),
    ...(environmentStillActive && typeof host.worktreeCardStyleInSettings === 'boolean'
      ? { worktreeCardStyleInSettings: host.worktreeCardStyleInSettings }
      : {})
  }
}

/** Older hosts reject unknown setting keys; only send newer card preferences when advertised. */
export function updates(patch: CardStyleSettings, environmentId: string): CardStyleSettings {
  return {
    ...(typeof patch.worktreeCardDetailsRow === 'boolean' &&
    webRuntimeState.worktreeCardDetailsRowRuntimeEnvironmentId === environmentId
      ? { worktreeCardDetailsRow: patch.worktreeCardDetailsRow }
      : {}),
    ...(typeof patch.compactWorktreeCards === 'boolean'
      ? { compactWorktreeCards: patch.compactWorktreeCards }
      : {}),
    ...(typeof patch.experimentalNewWorktreeCardStyle === 'boolean'
      ? { experimentalNewWorktreeCardStyle: patch.experimentalNewWorktreeCardStyle }
      : {}),
    ...(typeof patch.experimentalWorktreeCardV2 === 'boolean' &&
    webRuntimeState.worktreeCardV2RuntimeEnvironmentId === environmentId
      ? { experimentalWorktreeCardV2: patch.experimentalWorktreeCardV2 }
      : {})
  }
}
