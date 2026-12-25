import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron'
import { translateMain } from '../../i18n/main-i18n'

export type GpuFallbackRestartDecision = 'restart' | 'continue'

export function gpuFallbackRestartOptions(): MessageBoxOptions {
  return {
    type: 'warning',
    buttons: [
      translateMain('gpuFallback.restartPrompt.restartButton', 'Restart in Safe Mode'),
      translateMain('gpuFallback.restartPrompt.keepRunningButton', 'Keep Running')
    ],
    defaultId: 0,
    cancelId: 1,
    title: translateMain('gpuFallback.restartPrompt.title', 'Restart Orca in Safe Graphics Mode?'),
    message: translateMain(
      'gpuFallback.restartPrompt.message',
      "Orca's graphics process has crashed repeatedly."
    ),
    detail: translateMain(
      'gpuFallback.restartPrompt.detail',
      'Safe graphics mode disables hardware acceleration and WebGL for this Orca version. Terminals and 3D content may render more slowly. Keep Running leaves graphics settings unchanged.'
    )
  }
}

/** For the first try at recovery, which keeps hardware acceleration. */
export function restartWithoutAnimationOffloadOptions(): MessageBoxOptions {
  return {
    ...gpuFallbackRestartOptions(),
    buttons: [
      translateMain('gpuFallback.restartWithoutAnimationOffload.restartButton', 'Restart'),
      translateMain('gpuFallback.restartPrompt.keepRunningButton', 'Keep Running')
    ],
    title: translateMain(
      'gpuFallback.restartWithoutAnimationOffload.title',
      'Restart Orca Without Low-Power Animations?'
    ),
    detail: translateMain(
      'gpuFallback.restartWithoutAnimationOffload.detail',
      'Low-power animations are experimental and may be the cause. They stay off from the next start until Orca is updated or you turn them on again in Settings.'
    )
  }
}

export async function promptForGpuFallbackRestart(
  parentWindow?: BrowserWindow,
  options = gpuFallbackRestartOptions()
): Promise<GpuFallbackRestartDecision> {
  const { response } = parentWindow
    ? await dialog.showMessageBox(parentWindow, options)
    : await dialog.showMessageBox(options)
  return response === 0 ? 'restart' : 'continue'
}
