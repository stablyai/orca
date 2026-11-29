// "Use default command": clears an agent's custom Command in Settings → Agents on the chat's host,
// so the next start runs the stock CLI. Once the host acknowledges the reset, that failure's fix is
// the explicit second step (Retry, Try again) instead of another reset.
import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { mutateHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

export type NativeChatCommandReset = {
  busy: boolean
  /** Resets the Command for `failure`, the failed start the press came from. */
  run: (failure?: unknown) => void
  /** The failure whose reset the host acknowledged; undefined until one did. */
  resetFor?: unknown
}

/** True once an acknowledged reset fixed this failure, so it offers its retry instead. */
export function isCommandResetFor(
  reset: NativeChatCommandReset | null | undefined,
  failure: unknown
): boolean {
  return failure !== undefined && failure !== null && reset?.resetFor === failure
}

/** Clear `agent`'s custom Command where the chat runs: this app's settings, or its host's. */
export async function resetAgentCommand(
  target: RuntimeClientTarget,
  agent: TuiAgent,
  pairingRevision?: number
): Promise<void> {
  if (target.kind === 'environment') {
    if (pairingRevision === undefined) {
      throw new Error('agent_command_reset_pairing_unknown')
    }
    await mutateHostAgentLaunchSettings(
      { environmentId: target.environmentId, pairingRevision },
      { type: 'command', agent, value: '' }
    )
    return
  }
  const state = useAppStore.getState()
  const { [agent]: _custom, ...rest } = state.settings?.agentCmdOverrides ?? {}
  await state.updateSettingsOrThrow({ agentCmdOverrides: rest })
}

/** The row's one fix once a custom Command stopped before the agent started. */
export function commandResetAction(
  reset: NativeChatCommandReset | null | undefined,
  t: Translate = translate,
  failure?: unknown
): { label: string; primary: true; disabled: boolean; onClick: () => void } | null {
  return reset && !isCommandResetFor(reset, failure)
    ? {
        label: t('components.native-chat.commandReset.useDefault', 'Use default command'),
        primary: true,
        disabled: reset.busy,
        onClick: () => reset.run(failure)
      }
    : null
}

export function useNativeChatCommandReset(input: {
  agent: string
  target: RuntimeClientTarget
  onCommandReset?: () => void
}): NativeChatCommandReset | null {
  const { agent, target, onCommandReset } = input
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  // The chat's pairing, held across presses so a re-pair to another machine is never reset.
  const mountedPairingRevision = useMemo(
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined),
    [environmentId]
  )
  const pressedPairing = useRef<{ environmentId: string; revision: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [resetFor, setResetFor] = useState<unknown>(undefined)
  const run = useCallback(
    (failure?: unknown) => {
      if (!isTuiAgent(agent)) {
        return
      }
      setBusy(true)
      // Why latch: a pane opened before its host's pairing loaded holds the first one a press sees,
      // so a later press after a re-pair is still fenced to it.
      const latched =
        pressedPairing.current?.environmentId === environmentId
          ? pressedPairing.current.revision
          : undefined
      const pairingRevision =
        mountedPairingRevision ??
        latched ??
        (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined)
      if (environmentId && pairingRevision !== undefined) {
        pressedPairing.current = { environmentId, revision: pairingRevision }
      }
      void resetAgentCommand(target, agent, pairingRevision)
        .then(() => {
          setResetFor(failure)
          onCommandReset?.()
          toast.success(
            translate(
              'components.native-chat.commandReset.done',
              'Command reset. Choose Retry to restart a chat, choose Try again for bot setup, or send your message again.'
            )
          )
        })
        .catch(() =>
          toast.error(
            translate(
              'components.native-chat.commandReset.failed',
              'Could not reset the Command in Settings → Agents. Try again.'
            )
          )
        )
        .finally(() => setBusy(false))
    },
    [agent, target, environmentId, mountedPairingRevision, onCommandReset]
  )
  return useMemo(
    () => (isTuiAgent(agent) ? { busy, run, resetFor } : null),
    [agent, busy, run, resetFor]
  )
}
