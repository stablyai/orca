// "Use default command": clears an agent's custom Command in Settings → Agents on the chat's host,
// so the next start runs the stock CLI, then retries the start the custom Command failed.
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { mutateHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

export type NativeChatCommandReset = { busy: boolean; run: () => void }

/** Clear `agent`'s custom Command where the chat runs: this app's settings, or its host's. */
export async function resetAgentCommand(
  target: RuntimeClientTarget,
  agent: TuiAgent
): Promise<void> {
  if (target.kind === 'environment') {
    await mutateHostAgentLaunchSettings(
      { environmentId: target.environmentId },
      { type: 'command', agent, value: '' }
    )
    return
  }
  const state = useAppStore.getState()
  const { [agent]: _custom, ...rest } = state.settings?.agentCmdOverrides ?? {}
  await state.updateSettings({ agentCmdOverrides: rest })
}

/** The row's one fix once a custom Command stopped before the agent started. */
export function commandResetAction(
  reset: NativeChatCommandReset | null | undefined,
  t: Translate = translate
): { label: string; primary: true; disabled: boolean; onClick: () => void } | null {
  return reset
    ? {
        label: t('components.native-chat.commandReset.useDefault', 'Use default command'),
        primary: true,
        disabled: reset.busy,
        onClick: reset.run
      }
    : null
}

export function useNativeChatCommandReset(input: {
  agent: string
  target: RuntimeClientTarget
  /** Retries the failed start once the Command is back to the default. */
  onRechecked: () => void
}): NativeChatCommandReset | null {
  const { agent, target, onRechecked: onReset } = input
  const [busy, setBusy] = useState(false)
  const run = useCallback(() => {
    if (!isTuiAgent(agent)) {
      return
    }
    setBusy(true)
    void resetAgentCommand(target, agent)
      .then(onReset)
      .catch(() =>
        toast.error(
          translate(
            'components.native-chat.commandReset.failed',
            'Could not reset the Command in Settings → Agents. Try again.'
          )
        )
      )
      .finally(() => setBusy(false))
  }, [agent, target, onReset])
  return useMemo(() => (isTuiAgent(agent) ? { busy, run } : null), [agent, busy, run])
}
