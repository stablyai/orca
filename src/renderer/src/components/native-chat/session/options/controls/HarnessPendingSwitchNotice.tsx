import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

/** The switcher's footer while another agent is picked for the next message, with its Cancel. */
export function HarnessPendingSwitchNotice({
  harnessSwitch,
  onNotePick
}: {
  harnessSwitch: NativeChatHarnessSwitchControl
  onNotePick: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!harnessSwitch.pendingSwitch) {
    return null
  }
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-2.5 py-1.5 text-xs text-muted-foreground"
    >
      {/* A steer stays with the running agent, so only Cancel shows until a send would switch. */}
      <span>
        {harnessSwitch.nextSendSteers
          ? null
          : t(
              'components.native-chat.harnessSwitch.pendingNextTurn',
              'Switches to {{agent}} for your next message',
              { agent: structuredAgentLabel(harnessSwitch.pendingSwitch.agent) }
            )}
      </span>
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
