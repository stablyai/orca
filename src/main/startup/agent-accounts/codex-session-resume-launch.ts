import { createCodexSessionResumeLaunchPreparation } from '../../codex/history/resume/codex-session-resume-launch-preparation'
import { mainProcessState as state } from '../main-process-state'

const desktopResumeLaunch = createCodexSessionResumeLaunchPreparation({
  getRuntimeHome: () => state.core.providerAccounts?.current?.codexRuntimeHome ?? null,
  getSettings: () => state.store?.getSettings(),
  getRateLimits: () => state.core.rateLimits,
  advanceBlockedSelection: async (input) =>
    (await state.core.runtime
      ?.getAutomaticSwitchRuntime()
      .adapters.get('codex')
      ?.advanceBlockedSelectionForResume?.(input)) ?? false
})

export const prepareCodexSessionResumeForLaunch: typeof desktopResumeLaunch.prepareCodexSessionResumeForLaunch =
  async (args) => {
    await state.core.providerAccounts!.load()
    return desktopResumeLaunch.prepareCodexSessionResumeForLaunch(args)
  }

export const prepareCodexPinnedLaunchHome = desktopResumeLaunch.prepareCodexPinnedLaunchHome
