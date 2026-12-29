import { app } from 'electron'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import type {
  AnimationOffloadState,
  AnimationOffloadStatus
} from '#shared/app-lifecycle/animation-offload-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId
} from '../../updater/rollout/rollout-flags'
import { readActiveProfileId } from '../network-compatibility/http1-compatibility-profile-state'
import { animationOffloadState, setAnimationOffloadState } from './animation-offload-launch-state'
import {
  readAnimationOffloadMarker,
  readAnimationOffloadMarkerAtLaunch,
  writeAnimationOffloadMarker,
  type AnimationOffloadMarker
} from './animation-offload-marker'

/** Lets Stably's Electron build run endless CSS animations without waking the renderer for each frame. */
const CHROMIUM_FEATURE = 'CompositorAnimationOffload'
const OVERRIDE_ENV_VAR = 'ORCA_ANIMATION_OFFLOAD'
// One crash may be anything, such as a driver update; two in a session aren't a coincidence.
const GPU_CRASHES_BEFORE_PAUSE = 2

let gpuCrashes = 0
/** Read once per launch, as this process is the only writer. */
let marker: AnimationOffloadMarker | undefined
let markerWrites = Promise.resolve(true)
let markerSaved = true

/** Resolves to whether the next launch will see it. */
function updateMarker(next: AnimationOffloadMarker): Promise<boolean> {
  if (!markerSaved || JSON.stringify(marker) !== JSON.stringify(next)) {
    marker = next
    // Best effort: until a write succeeds, the next launch keeps the previous choice.
    markerWrites = markerWrites
      .then(() => writeAnimationOffloadMarker(app.getPath('userData'), next))
      .then(
        () => (markerSaved = true),
        () => (markerSaved = false)
      )
  }
  return markerWrites
}

function isSupported(): boolean {
  // Nothing follows the setting in the backend-owned mode, so it couldn't be turned off again.
  return process.versions.compositorAnimationOffload === '1' && !isDesktopCoreOwnerBackend()
}

export function resolveAnimationOffloadState(input: {
  supported: boolean
  marker: AnimationOffloadMarker
  profileId: string | null | undefined
  appVersion: string
  override?: string
}): AnimationOffloadState {
  if (!input.supported) {
    return 'unsupported'
  }
  if (input.override === '1' || input.override === '0') {
    return input.override === '1' ? 'active' : 'off'
  }
  if (!input.profileId || !input.marker.enabledProfiles.includes(input.profileId)) {
    return 'off'
  }
  return input.marker.pausedVersion === input.appVersion ? 'paused' : 'active'
}

/** Decides for this launch; call once, before ready and only with hardware acceleration. */
export function animationOffloadChromiumFeatures(): string[] {
  const userDataPath = app.getPath('userData')
  marker = readAnimationOffloadMarkerAtLaunch(userDataPath)
  const state = resolveAnimationOffloadState({
    supported: isSupported(),
    marker,
    profileId: marker.enabledProfiles.length > 0 ? readActiveProfileId(userDataPath) : undefined,
    appVersion: app.getVersion(),
    override: process.env[OVERRIDE_ENV_VAR]
  })
  setAnimationOffloadState(state)
  return state === 'active' ? [CHROMIUM_FEATURE] : []
}

function isKillSwitched(): boolean {
  return !resolveRolloutFlag('animation-offload', {
    config: latestRolloutConfig(),
    appVersion: app.getVersion(),
    installId: rolloutInstallId()
  })
}

/** Carries the setting over to the next launch; turning it on again is a retry after crashes. */
export async function syncAnimationOffloadMarker(
  profileId: string,
  settings: Pick<GlobalSettings, 'experimentalAnimationOffload'>,
  options: { clearPause?: boolean } = {}
): Promise<void> {
  await loadCachedRolloutConfig()
  // Not read at launch without hardware acceleration.
  marker ??= await readAnimationOffloadMarker(app.getPath('userData'))
  if (options.clearPause) {
    gpuCrashes = 0
  }
  const { enabledProfiles, pausedVersion } = marker
  const killSwitched = isKillSwitched()
  // A launch can't check the switch, so it empties the list; each profile puts itself back once it's lifted.
  const others = killSwitched ? [] : enabledProfiles.filter((id) => id !== profileId)
  const enabled = settings.experimentalAnimationOffload === true && !killSwitched
  await updateMarker({
    enabledProfiles: enabled ? [...others, profileId] : others,
    ...(pausedVersion !== undefined && !options.clearPause ? { pausedVersion } : {})
  })
}

function pauseForThisVersion(): Promise<boolean> {
  return updateMarker({
    enabledProfiles: marker?.enabledProfiles ?? [],
    pausedVersion: app.getVersion()
  })
}

export async function noteGpuCrashForAnimationOffload(): Promise<void> {
  if (animationOffloadState() !== 'active') {
    return
  }
  gpuCrashes += 1
  if (gpuCrashes >= GPU_CRASHES_BEFORE_PAUSE) {
    await pauseForThisVersion()
  }
}

/** Whether restarting without offload is worth a try before giving up hardware acceleration. */
export async function pauseAnimationOffloadForGpuCrashBurst(): Promise<boolean> {
  // The override would turn it on again.
  const forced = process.env[OVERRIDE_ENV_VAR] === '1'
  return animationOffloadState() === 'active' && !forced && (await pauseForThisVersion())
}

export async function readAnimationOffloadStatus(): Promise<AnimationOffloadStatus> {
  // A change of the setting waits for this too, so its effect is included.
  await loadCachedRolloutConfig()
  return {
    state: animationOffloadState(),
    pausedAfterCrash: marker?.pausedVersion === app.getVersion(),
    killSwitched: isKillSwitched()
  }
}
