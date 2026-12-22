import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'

function pairingKey(environment: StoredWebRuntimeEnvironment): string {
  return JSON.stringify([environment.id, environment.pairingRevision ?? environment.createdAt])
}

type CardStyleSettings = Pick<
  Partial<GlobalSettings>,
  | 'experimentalNewWorktreeCardStyle'
  | 'experimentalWorktreeCardV2'
  | 'worktreeCardStyleInSettings'
  | 'worktreeCardDetailsRow'
  | 'compactWorktreeCards'
  | 'compactWorktreeCardHover'
>

/** Mirror card preferences and remember whether this host accepts newer card-style fields. */
export function read(
  host: CardStyleSettings,
  environment: StoredWebRuntimeEnvironment,
  environmentStillActive: boolean
): CardStyleSettings {
  if (environmentStillActive) {
    const environmentId = environment.id
    webRuntimeState.worktreeCardDetailsRowRuntimeEnvironmentId =
      typeof host.worktreeCardDetailsRow === 'boolean' ? environmentId : null
    webRuntimeState.worktreeCardV2RuntimeEnvironmentId =
      typeof host.experimentalWorktreeCardV2 === 'boolean' ? environmentId : null
    webRuntimeState.compactWorktreeCardHoverPairingKey =
      typeof host.compactWorktreeCardHover === 'boolean' ? pairingKey(environment) : null
  }
  return {
    ...(environmentStillActive && typeof host.worktreeCardDetailsRow === 'boolean'
      ? { worktreeCardDetailsRow: host.worktreeCardDetailsRow }
      : {}),
    ...(typeof host.compactWorktreeCards === 'boolean'
      ? { compactWorktreeCards: host.compactWorktreeCards }
      : {}),
    ...(environmentStillActive && typeof host.compactWorktreeCardHover === 'boolean'
      ? { compactWorktreeCardHover: host.compactWorktreeCardHover }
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
export function updates(
  patch: CardStyleSettings,
  environment: StoredWebRuntimeEnvironment
): CardStyleSettings {
  const environmentId = environment.id
  return {
    ...(typeof patch.worktreeCardDetailsRow === 'boolean' &&
    webRuntimeState.worktreeCardDetailsRowRuntimeEnvironmentId === environmentId
      ? { worktreeCardDetailsRow: patch.worktreeCardDetailsRow }
      : {}),
    ...(typeof patch.compactWorktreeCards === 'boolean'
      ? { compactWorktreeCards: patch.compactWorktreeCards }
      : {}),
    ...(typeof patch.compactWorktreeCardHover === 'boolean' &&
    webRuntimeState.compactWorktreeCardHoverPairingKey === pairingKey(environment)
      ? { compactWorktreeCardHover: patch.compactWorktreeCardHover }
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
