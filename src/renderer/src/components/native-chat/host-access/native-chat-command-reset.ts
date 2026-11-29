// "Use default command": clears an agent's Command in Settings → Agents on the chat's host, so the
// next start runs the stock CLI. The reset never retries by itself: once the host acknowledges it,
// that failure's fix is the explicit second step (Retry, Continue, Try again).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { mutateHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { AgentLaunchSettings } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import { AGENT_LAUNCH_COMMAND_COMPARE_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type NativeChatCommandReset = {
  busy: boolean
  /** Resets the Command for `failure`, the failed start the press came from. `fingerprint`: the
   *  host's fingerprint of the Command that failed, so a newer one saved since is left alone. */
  run: (failure?: unknown, fingerprint?: string) => void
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

/** `reset`: the Command was cleared. `changed`: the Command that failed was no longer saved, so a
 *  newer one (or none) was left as it is. Either way the failed Command no longer runs. */
export type AgentCommandResetOutcome = 'reset' | 'changed'

/** Clear `agent`'s Command where the chat runs, through the host's own durable settings write, only
 *  while it is still the one `fingerprint` names. A failure without one clears it as is. */
export async function resetAgentCommand(
  target: RuntimeClientTarget,
  agent: TuiAgent,
  pairingRevision?: number,
  fingerprint?: string
): Promise<AgentCommandResetOutcome> {
  let settings: AgentLaunchSettings
  if (target.kind === 'environment') {
    if (pairingRevision === undefined) {
      throw new Error('agent_command_reset_pairing_unknown')
    }
    // Only a host with the capability fingerprints its failures; an older one clears as before.
    const compares =
      fingerprint !== undefined &&
      (await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        AGENT_LAUNCH_COMMAND_COMPARE_CAPABILITY
      ))
    settings = await mutateHostAgentLaunchSettings(
      { environmentId: target.environmentId, pairingRevision },
      {
        type: 'command',
        agent,
        value: '',
        ...(compares ? { expectedFingerprint: fingerprint } : {})
      }
    )
  } else {
    settings = (
      await callRuntimeRpc<{ settings: AgentLaunchSettings }>(
        target,
        'settings.mutateAgentLaunch',
        {
          type: 'command',
          agent,
          value: '',
          ...(fingerprint ? { expectedFingerprint: fingerprint } : {})
        }
      )
    ).settings
  }
  return settings.agentCmdOverrides?.[agent]?.trim() ? 'changed' : 'reset'
}

/** The row's one fix once a Command stopped the agent from starting. */
export function commandResetAction(
  reset: NativeChatCommandReset | null | undefined,
  t: Translate = translate,
  failure?: unknown,
  fingerprint?: string
): { label: string; primary: true; disabled: boolean; onClick: () => void } | null {
  return reset && !isCommandResetFor(reset, failure)
    ? {
        label: t('components.native-chat.commandReset.useDefault', 'Use default command'),
        primary: true,
        disabled: reset.busy,
        onClick: () => reset.run(failure, fingerprint)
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
  // Why: the chat's failures came from the first pairing it saw, so a reset is bound to that one,
  // never to a re-pair under the same id (another machine) that a later press happens to see.
  const origin = useRef<{ environmentId: string; revision: number } | null>(null)
  const latchOrigin = useCallback((): number | undefined => {
    if (!environmentId) {
      origin.current = null
      return undefined
    }
    if (origin.current?.environmentId !== environmentId) {
      const revision = getRuntimeEnvironmentRevision(environmentId)
      origin.current = revision === undefined ? null : { environmentId, revision }
    }
    return origin.current?.revision
  }, [environmentId])
  useEffect(() => {
    latchOrigin()
    // Each publication, so a pairing loaded and replaced before any press is still the first one.
    return environmentId
      ? onRuntimeEnvironmentRevisionsPublished(() => void latchOrigin())
      : undefined
  }, [environmentId, latchOrigin])
  const [busy, setBusy] = useState(false)
  const [resetFor, setResetFor] = useState<unknown>(undefined)
  const run = useCallback(
    (failure?: unknown, fingerprint?: string) => {
      if (!isTuiAgent(agent)) {
        return
      }
      setBusy(true)
      void resetAgentCommand(target, agent, latchOrigin(), fingerprint)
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
