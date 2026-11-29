// "Use default command": clears an agent's custom Command in Settings → Agents on the chat's host,
// so the next start runs the stock CLI. Once the host acknowledges the reset, that failure's fix is
// the explicit second step (Retry, Try again) instead of another reset.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  mutateHostAgentLaunchSettings,
  readHostAgentLaunchSettings
} from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { AGENT_LAUNCH_COMMAND_COMPARE_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { readAgentCommand } from '../../../../../shared/agent-session/failures/agent-session-failure-details'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

export type NativeChatCommandReset = {
  busy: boolean
  /** Resets the Command for `failure`, the failed start the press came from. `failedCommand`: the
   *  Command that failure records, so a newer one saved since is left alone. */
  run: (failure?: unknown, failedCommand?: string) => void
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

/** `reset`: the Command was cleared. `changed`: the failed Command was no longer saved, so a newer
 *  one (or none) was left as it is. Either way the failed Command no longer runs. */
export type AgentCommandResetOutcome = 'reset' | 'changed'

/** Clear `agent`'s custom Command where the chat runs (this app's settings, or its host's), only
 *  while it is still `failedCommand`, the one the failure records. Unrecorded: cleared as is. */
export async function resetAgentCommand(
  target: RuntimeClientTarget,
  agent: TuiAgent,
  pairingRevision?: number,
  failedCommand?: string
): Promise<AgentCommandResetOutcome> {
  const stillFailed = (saved: string | undefined): boolean =>
    failedCommand === undefined || readAgentCommand(saved) === failedCommand
  if (target.kind === 'environment') {
    if (pairingRevision === undefined) {
      throw new Error('agent_command_reset_pairing_unknown')
    }
    const owner = { environmentId: target.environmentId, pairingRevision }
    let expected = failedCommand
    if (
      expected !== undefined &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        AGENT_LAUNCH_COMMAND_COMPARE_CAPABILITY
      ))
    ) {
      // Older hosts refuse `expected`: compare first. An edit there in between is the one gap.
      const saved = await readHostAgentLaunchSettings(owner)
      if (!saved || !stillFailed(saved.agentCmdOverrides?.[agent])) {
        return 'changed'
      }
      expected = undefined
    }
    const settings = await mutateHostAgentLaunchSettings(owner, {
      type: 'command',
      agent,
      value: '',
      ...(expected !== undefined ? { expected } : {})
    })
    return readAgentCommand(settings.agentCmdOverrides?.[agent]) === undefined ? 'reset' : 'changed'
  }
  const state = useAppStore.getState()
  const { [agent]: custom, ...rest } = state.settings?.agentCmdOverrides ?? {}
  if (!stillFailed(custom)) {
    return 'changed'
  }
  await state.updateSettingsOrThrow({ agentCmdOverrides: rest })
  return 'reset'
}

/** The row's one fix once a custom Command stopped before the agent started. */
export function commandResetAction(
  reset: NativeChatCommandReset | null | undefined,
  t: Translate = translate,
  failure?: unknown,
  failedCommand?: string
): { label: string; primary: true; disabled: boolean; onClick: () => void } | null {
  return reset && !isCommandResetFor(reset, failure)
    ? {
        label: t('components.native-chat.commandReset.useDefault', 'Use default command'),
        primary: true,
        disabled: reset.busy,
        onClick: () => reset.run(failure, failedCommand)
      }
    : null
}

type PairingOrigin = { environmentId: string; revision?: number; replacedUnseen?: true }

export function useNativeChatCommandReset(input: {
  agent: string
  target: RuntimeClientTarget
  onCommandReset?: () => void
}): NativeChatCommandReset | null {
  const { agent, target, onCommandReset } = input
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  // Why: the chat's failures came from the first pairing it showed, so a reset is bound to that
  // one, never to a re-pair under the same id that a press happens to see.
  const origin = useRef<PairingOrigin | null>(null)
  const latchOrigin = useCallback((): PairingOrigin | null => {
    if (!environmentId) {
      origin.current = null
      return null
    }
    if (origin.current?.environmentId !== environmentId) {
      origin.current = { environmentId }
    }
    const held = origin.current
    if (held.revision === undefined && !held.replacedUnseen) {
      held.revision = getRuntimeEnvironmentRevision(environmentId)
    }
    return held
  }, [environmentId])
  // Every commit, not the press: the pairing a failure was shown under, before any replacement.
  useEffect(() => {
    latchOrigin()
  })
  useEffect(() => {
    if (!environmentId) {
      return undefined
    }
    return onRuntimeEnvironmentRevisionsChanged((ids) => {
      const held = origin.current
      // Loaded and replaced before this chat showed it: which one its failure came from is unknown.
      if (
        ids.includes(environmentId) &&
        held?.environmentId === environmentId &&
        held.revision === undefined
      ) {
        held.replacedUnseen = true
      }
    })
  }, [environmentId])
  const [busy, setBusy] = useState(false)
  const [resetFor, setResetFor] = useState<unknown>(undefined)
  const run = useCallback(
    (failure?: unknown, failedCommand?: string) => {
      if (!isTuiAgent(agent)) {
        return
      }
      setBusy(true)
      const held = latchOrigin()
      const reset = held?.replacedUnseen
        ? Promise.reject(runtimeEnvironmentPairingChangedError())
        : resetAgentCommand(target, agent, held?.revision, failedCommand)
      void reset
        .then((outcome) => {
          setResetFor(failure)
          onCommandReset?.()
          toast.success(
            outcome === 'reset'
              ? translate(
                  'components.native-chat.commandReset.done',
                  'Command reset. Choose Retry, Continue or Try again to start it again, or send your message again.'
                )
              : translate(
                  'components.native-chat.commandReset.changed',
                  'That Command is no longer set in Settings → Agents, so nothing changed. Choose Retry, Continue or Try again to start it again.'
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
    [agent, target, latchOrigin, onCommandReset]
  )
  return useMemo(
    () => (isTuiAgent(agent) ? { busy, run, resetFor } : null),
    [agent, busy, run, resetFor]
  )
}
