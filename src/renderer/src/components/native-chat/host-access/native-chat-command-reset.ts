// "Use default command": clears an agent's Command in Settings → Agents on the chat's host, so the
// next start runs the stock CLI. The reset never retries by itself: once the host acknowledges it,
// that failure's fix is the explicit second step (Retry, Continue, Try again).
import { openAgentSettingsAction } from '../../settings/navigation/open-agent-settings'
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
import {
  AGENT_COMMAND_FINGERPRINT_UNVERIFIABLE,
  AGENT_LAUNCH_COMMAND_COMPARE_CAPABILITY
} from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type NativeChatCommandReset = {
  busy: boolean
  /** Resets the Command for `failure`, the failed start the press came from. `fingerprint`: the
   *  host's fingerprint of the Command that failed, so a newer one saved since is left alone. */
  run: (failure?: unknown, fingerprint?: string) => void
  /** The failures whose reset the host acknowledged: each a launch, transcript row or bot send. */
  acknowledged: ReadonlySet<unknown>
}

/** True once an acknowledged reset fixed this failure, so it offers its retry instead. */
export function isCommandResetFor(
  reset: NativeChatCommandReset | null | undefined,
  failure: unknown
): boolean {
  return failure !== undefined && failure !== null && reset?.acknowledged.has(failure) === true
}

/** `reset`: the Command was cleared. `changed`: the Command that failed was no longer saved, so a
 *  newer one (or none) was left as it is. Either way the failed Command no longer runs. */
export type AgentCommandResetOutcome = 'reset' | 'changed'

/** Clear `agent`'s Command where the chat runs, through the host's own durable settings write, only
 *  while it is still the one `fingerprint` (the failure's own authority) names. A host that can't
 *  compare is refused: clearing there could take a Command saved after the failure. */
export async function resetAgentCommand(
  target: RuntimeClientTarget,
  agent: TuiAgent,
  pairingRevision: number | undefined,
  fingerprint: string
): Promise<AgentCommandResetOutcome> {
  const mutation = { type: 'command' as const, agent, value: '', expectedFingerprint: fingerprint }
  let settings: AgentLaunchSettings
  if (target.kind === 'environment') {
    if (pairingRevision === undefined) {
      throw new Error('agent_command_reset_pairing_unknown')
    }
    if (
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        AGENT_LAUNCH_COMMAND_COMPARE_CAPABILITY
      ))
    ) {
      throw new Error(AGENT_COMMAND_FINGERPRINT_UNVERIFIABLE)
    }
    settings = await mutateHostAgentLaunchSettings(
      { environmentId: target.environmentId, pairingRevision },
      mutation
    )
  } else {
    settings = (
      await callRuntimeRpc<{ settings: AgentLaunchSettings }>(
        target,
        'settings.mutateAgentLaunch',
        mutation
      )
    ).settings
  }
  return settings.agentCmdOverrides?.[agent]?.trim() ? 'changed' : 'reset'
}

function resetFailedText(error: unknown): string {
  return error instanceof Error && error.message === AGENT_COMMAND_FINGERPRINT_UNVERIFIABLE
    ? translate(
        'components.native-chat.commandReset.unverifiable',
        "Couldn't confirm which Command failed, so it wasn't reset. Change it in Settings → Agents."
      )
    : translate(
        'components.native-chat.commandReset.failed',
        'Could not reset the Command in Settings → Agents. Try again.'
      )
}

/** The row's one fix once a Command stopped the agent from starting. Only a failure that names its
 *  Command by fingerprint may reset it; any other (a notice before any start, an older failure)
 *  offers Settings instead, so a reset can never take a Command saved since. */
export function commandResetAction(
  reset: NativeChatCommandReset | null | undefined,
  t: Translate = translate,
  failure?: unknown,
  fingerprint?: string
): { label: string; primary: true; disabled: boolean; onClick: () => void } | null {
  return reset && fingerprint && !isCommandResetFor(reset, failure)
    ? {
        label: t('components.native-chat.commandReset.useDefault', 'Use default command'),
        primary: true,
        disabled: reset.busy,
        onClick: () => reset.run(failure, fingerprint)
      }
    : null
}

/** The fix for a start the Command setting stopped: reset with the failure's own fingerprint, else
 *  Settings; none once that failure's reset is acknowledged, so its retry shows instead. */
export function commandSettingAction(
  reset: NativeChatCommandReset | null | undefined,
  host: RuntimeClientTarget | undefined,
  t: Translate,
  failure: unknown,
  fingerprint: string | undefined
): { label: string; primary: true; disabled: boolean; onClick: () => void } | undefined {
  if (isCommandResetFor(reset, failure)) {
    return undefined
  }
  return (
    commandResetAction(reset, t, failure, fingerprint) ?? {
      ...openAgentSettingsAction(host, t),
      primary: true
    }
  )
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
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<unknown>>(() => new Set())
  const run = useCallback(
    (failure?: unknown, fingerprint?: string) => {
      if (!isTuiAgent(agent) || !fingerprint) {
        return
      }
      setBusy(true)
      void resetAgentCommand(target, agent, latchOrigin(), fingerprint)
        .then((outcome) => {
          if (failure !== undefined && failure !== null) {
            setAcknowledged((current) => new Set(current).add(failure))
          }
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
        .catch((error: unknown) => toast.error(resetFailedText(error)))
        .finally(() => setBusy(false))
    },
    [agent, target, latchOrigin, onCommandReset]
  )
  return useMemo(
    () => (isTuiAgent(agent) ? { busy, run, acknowledged } : null),
    [agent, busy, run, acknowledged]
  )
}
