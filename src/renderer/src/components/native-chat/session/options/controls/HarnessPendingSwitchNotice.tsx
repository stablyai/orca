import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

/** "Switches to GPT-6.3 Astra for your next message", naming the command line when the stage came from it. */
export function pendingSwitchWords(
  t: Translate,
  harnessSwitch: Pick<NativeChatHarnessSwitchControl, 'targetModelLabel'> & {
    pendingSwitch: NonNullable<NativeChatHarnessSwitchControl['pendingSwitch']>
  }
): string {
  const { pendingSwitch, targetModelLabel } = harnessSwitch
  const words = t(
    'components.native-chat.harnessSwitch.pendingNextTurn',
    'Switches to {{agent}} for your next message',
    { agent: targetModelLabel ?? structuredAgentLabel(pendingSwitch.agent) }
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
  const { pendingSwitch } = harnessSwitch
  if (!pendingSwitch || harnessSwitch.hidePendingSwitchNotice) {
    return null
  }
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-2.5 py-1.5 text-xs text-muted-foreground"
    >
      <span>{pendingSwitchWords(t, { ...harnessSwitch, pendingSwitch })}</span>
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
