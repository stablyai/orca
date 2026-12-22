import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  requireActiveEnvironmentOrNull,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'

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
    ...(environmentStillActive && typeof host.experimentalNewWorktreeCardStyle === 'boolean'
      ? { experimentalNewWorktreeCardStyle: host.experimentalNewWorktreeCardStyle }
      : {}),
    // Why: a host older than v2 draws v1 and still offers the card-style switch, so mirror that.
    ...(environmentStillActive
      ? {
          experimentalWorktreeCardV2:
            typeof host.experimentalWorktreeCardV2 === 'boolean'
              ? host.experimentalWorktreeCardV2
              : false,
          worktreeCardStyleInSettings:
            typeof host.worktreeCardStyleInSettings === 'boolean'
              ? host.worktreeCardStyleInSettings
              : typeof host.experimentalWorktreeCardV2 !== 'boolean'
        }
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

export function hasHostGatedUpdate(patch: CardStyleSettings): boolean {
  return (
    typeof patch.worktreeCardDetailsRow === 'boolean' ||
    typeof patch.experimentalWorktreeCardV2 === 'boolean'
  )
}

/** Drops card preferences from a reply when the user has moved to another host. */
export function stripStaleReply(reply: CardStyleSettings, environmentId: string): void {
  if (requireActiveEnvironmentOrNull()?.id !== environmentId) {
    delete reply.worktreeCardDetailsRow
    delete reply.experimentalWorktreeCardV2
    delete reply.worktreeCardStyleInSettings
    delete reply.experimentalNewWorktreeCardStyle
  }
}
