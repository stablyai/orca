import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

/** "Switches to GPT-6.3 Astra for your next message", naming the command line when the stage came from it. */
export function pendingSwitchWords(
  t: Translate,
  harnessSwitch: Pick<NativeChatHarnessSwitchControl, 'targetModelLabel' | 'target'> & {
    pendingSwitch: NonNullable<NativeChatHarnessSwitchControl['pendingSwitch']>
    executionHostId?: string
    statuses?: Parameters<typeof structuredAgentLabel>[2]
  }
): string {
  const { pendingSwitch, targetModelLabel, target, executionHostId, statuses } = harnessSwitch
  const hostId = executionHostId ?? (target ? getRuntimeTargetHostId(target) : undefined)
  const words = t(
    'components.native-chat.harnessSwitch.pendingNextTurn',
    'Switches to {{agent}} for your next message',
    { agent: targetModelLabel ?? structuredAgentLabel(pendingSwitch.agent, hostId, statuses) }
  )
  return pendingSwitch.changedVia === 'cli'
    ? `${words} · ${t('components.native-chat.harnessSwitch.viaCli', 'via CLI')}`
    : words
}

/** The switcher's footer while another agent is picked for the next message, with its Cancel. */
export function HarnessPendingSwitchNotice({
  harnessSwitch,
  onNotePick
}: {
  harnessSwitch: NativeChatHarnessSwitchControl
  onNotePick: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const executionHostId = harnessSwitch.target
    ? getRuntimeTargetHostId(harnessSwitch.target)
    : undefined
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const { pendingSwitch } = harnessSwitch
  if (!pendingSwitch || harnessSwitch.hidePendingSwitchNotice) {
    return null
  }
  const notice = recomputeOn([revision, statuses], () =>
    pendingSwitchWords(t, { ...harnessSwitch, pendingSwitch, executionHostId, statuses })
  )
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-2.5 py-1.5 text-xs text-muted-foreground"
    >
      <span>{notice}</span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={harnessSwitch.switching}
        onClick={() => {
          onNotePick()
          void harnessSwitch.switchTo(harnessSwitch.activeAgent)
        }}
      >
        {t('common.cancel', 'Cancel')}
      </Button>
    </div>
  )
}
