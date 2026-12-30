import { createCodexSessionResumeLaunchPreparation } from '../../codex/history/resume/codex-session-resume-launch-preparation'
import { mainProcessState as state } from '../main-process-state'

const desktopResumeLaunch = createCodexSessionResumeLaunchPreparation({
  getRuntimeHome: () => state.core.codexRuntimeHome,
  getSettings: () => state.store?.getSettings(),
  getRateLimits: () => state.core.rateLimits,
  advanceBlockedSelection: async (input) =>
    (await state.core.runtime?.parts.usageLimits
      .getAutomaticSwitchRuntime()
      .adapters.get('codex')
      ?.advanceBlockedSelectionForResume?.(input)) ?? false
})

export const { prepareCodexSessionResumeForLaunch, prepareCodexPinnedLaunchHome } =
  desktopResumeLaunch
