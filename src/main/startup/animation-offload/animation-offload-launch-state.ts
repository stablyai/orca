import type { AnimationOffloadState } from '../../../shared/app-lifecycle/animation-offload-contract'

// Free of Electron, for telemetry code that the headless runtime loads too.
let launchState: AnimationOffloadState = 'unsupported'

export function animationOffloadState(): AnimationOffloadState {
  return launchState
}

export function setAnimationOffloadState(state: AnimationOffloadState): void {
  launchState = state
}
