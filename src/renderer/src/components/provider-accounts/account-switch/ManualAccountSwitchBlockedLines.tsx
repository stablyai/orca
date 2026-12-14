import { useAppStore } from '@/store/index'
import type { ManualAccountSwitchBlockedGroup } from '../../../../../shared/agent-accounts/manual-account-switch-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getCodexHistorySharingTitle } from '@/components/settings/agents/behavior/codex-history-sharing-copy'

const CODEX_SETTING = 'Share Codex history across accounts'

/** One muted line per reason the host left chats or terminals on their account. */
export function ManualAccountSwitchBlockedLines({
  owner,
  blocked,
  onOpenSetting
}: {
  owner: RuntimeClientTarget
  blocked: readonly ManualAccountSwitchBlockedGroup[]
  /** The dialog closes first so Settings isn't left behind its overlay. */
  onOpenSetting?: () => void
}): React.JSX.Element {
  const openCodexSetting = (): void => {
    onOpenSetting?.()
    const store = useAppStore.getState()
    store.openSettingsPage()
    store.openSettingsTarget({
      pane: 'agents',
      repoId: null,
      ...(owner.kind === 'environment' ? { hostScope: owner } : {})
    })
  }
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {blocked.map(({ reason, message }) => {
        const [before, after] = message.split(CODEX_SETTING)
        return (
          <p key={reason}>
            {reason === 'codex_history_isolated' && after !== undefined ? (
              <>
                {before}
                <button type="button" className="underline" onClick={openCodexSetting}>
                  {getCodexHistorySharingTitle()}
                </button>
                {after}
              </>
            ) : (
              message
            )}
          </p>
        )
      })}
    </div>
  )
}
