import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { codexLaunchAccountPin } from '../../../../shared/agent-accounts/launch-account-pin'

/** A launch pinned to its own account takes that home, hooks ready; the host's selection stays untouched. */
export async function resolvePinnedCodexLaunchHome(
  args: {
    preAdopted: boolean
    launchAgent: string | undefined
    deps: { getSettings?: () => GlobalSettings | undefined }
  },
  env: Readonly<Record<string, string | undefined>> | undefined
): Promise<string | null> {
  const home = args.preAdopted ? null : codexLaunchAccountPin(env)
  if (home && args.launchAgent === 'codex') {
    const { prepareCodexHooksForPinnedHome } =
      await import('../../../codex/hooks/installation/codex-pinned-home-hooks')
    await prepareCodexHooksForPinnedHome(home, () => args.deps.getSettings?.())
  }
  return home
}
