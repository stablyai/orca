// The room composer's agent switcher, for the one bot that would answer. A room post carries no pick,
// so the host keeps it on that bot's member chat and the post waits until it is saved there.
import { useCallback, useMemo, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useHarnessSwitchAvailability } from '../native-chat/session/options/structured/use-harness-switch-availability'
import type { NativeChatHarnessSwitchControl } from '../native-chat/session/options/structured/use-native-chat-harness-switch'
import type { BotGroupSession } from './BotGroupSessionReader'

export function useBotGroupAgentPick(
  target: RuntimeClientTarget | null,
  worktreeId: string | undefined,
  chosen: Pick<BotGroupSession, 'harnessSwitch'> | undefined
): {
  harnessSwitch: NativeChatHarnessSwitchControl | null
  /** Waits for a pick still being saved; throws the words to show when the host refused it. */
  settlePick: () => Promise<void>
} {
  const t = useTranslate()
  const { unavailable } = useHarnessSwitchAvailability(target, true)
  const savingRef = useRef<{ saved: Promise<boolean>; activeAgent: string } | null>(null)
  const control = chosen?.harnessSwitch ?? null
  const harnessSwitch = useMemo(
    () =>
      control && {
        ...control,
        ...(worktreeId ? { worktreeId } : {}),
        ...(unavailable ? { unavailable } : {}),
        switchTo: async (...pick: Parameters<typeof control.switchTo>) => {
          const saving = { saved: control.switchTo(...pick), activeAgent: control.activeAgent }
          savingRef.current = saving
          const saved = await saving.saved
          if (savingRef.current === saving) {
            savingRef.current = null
          }
          return saved
        }
      },
    [control, unavailable, worktreeId]
  )
  const settlePick = useCallback(async () => {
    const saving = savingRef.current
    if (saving && !(await saving.saved)) {
      throw new Error(
        t(
          'components.native-chat.failureWords.agentSwitchFailed',
          "Couldn't switch agents, so this chat stays on {{agent}}.",
          { agent: structuredAgentLabel(saving.activeAgent) }
        )
      )
    }
  }, [t])
  return { harnessSwitch, settlePick }
}
