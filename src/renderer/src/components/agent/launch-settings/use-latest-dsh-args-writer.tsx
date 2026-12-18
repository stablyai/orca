import { useEffect, useRef, useState } from 'react'
import { useAppStateValueWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { resolveStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveTuiAgentLaunchArgs } from '../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { AgentChoicePatch } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation
} from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { DshProfilePatchEditor } from './DshProfilePatchEditor'

/** Serializes DSH argument saves, coordinates busy state with raw Arguments, and carries forward only succeeded writes until props refresh. */
export function useLatestDshArgsWriter(
  detectionTarget: AgentDetectionTarget,
  settings: AgentLaunchSettings,
  choicesSupported: boolean
): {
  busy: boolean
  choiceSave: (
    agent: TuiAgent,
    mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>
  ) => (patch: AgentChoicePatch | undefined, userArgs: string) => Promise<void>
  bindRow: (
    agent: string,
    visible: boolean,
    renderedArgs: string,
    persist: (value: string) => void | Promise<void>
  ) => {
    onSaveArgs: (value: string) => Promise<void>
    launchOverlay?: { editor?: React.ReactNode; argsDisabled?: boolean }
  }
} {
  const targetHostPlatform = useAppStateValueWithHostStatuses((appState, statuses) => {
    if (detectionTarget.kind === 'runtime') {
      return lastVerifiedRuntimeStatus(statuses.get(detectionTarget.environmentId))?.hostPlatform
    }
    if (detectionTarget.kind === 'ssh') {
      return appState.sshConnectionStates.get(detectionTarget.connectionId)?.remotePlatform
    }
    return typeof window !== 'undefined' ? window.api?.platform?.get().platform : undefined
  })
  const dshStartupShell = resolveStartupShell(targetHostPlatform)
  const dshRenderedArgs =
    choicesSupported && settings.agentChoices
      ? (settings.agentChoices.userArgs.dsh ?? '')
      : settings.agentPermission
        ? (settings.agentPermission.userArgs.dsh ?? '')
        : resolveTuiAgentLaunchArgs('dsh', settings)

  const tailRef = useRef<Promise<void>>(Promise.resolve())
  const inFlightRef = useRef(0)
  const committedRef = useRef<{ value: string; baseRendered: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (
      inFlightRef.current === 0 &&
      committedRef.current &&
      dshRenderedArgs !== committedRef.current.baseRendered
    ) {
      committedRef.current = null
    }
  }, [dshRenderedArgs])

  const enqueueDsh = (
    fallbackArgs: string,
    compute: (latest: string) => string,
    persist: (value: string) => void | Promise<void>
  ): Promise<void> => {
    inFlightRef.current += 1
    if (inFlightRef.current === 1) {
      setBusy(true)
    }
    const run = async (): Promise<void> => {
      const active = committedRef.current
      const base =
        active && (inFlightRef.current > 1 || active.baseRendered === fallbackArgs)
          ? active.value
          : fallbackArgs
      const nextValue = compute(base)
      try {
        await persist(nextValue)
        committedRef.current = { value: nextValue, baseRendered: fallbackArgs }
      } finally {
        inFlightRef.current -= 1
        if (inFlightRef.current === 0) {
          setBusy(false)
        }
      }
    }
    const queued = tailRef.current.catch(() => undefined).then(run)
    tailRef.current = queued.catch(() => undefined)
    return queued
  }

  const trackSave = async (
    agent: string,
    value: string,
    persist: (value: string) => void | Promise<void>
  ): Promise<void> => {
    if (agent === 'dsh') {
      await enqueueDsh(dshRenderedArgs, () => value, persist)
      return
    }
    await persist(value)
  }

  const choiceSave =
    (agent: TuiAgent, mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>) =>
    (patch: AgentChoicePatch | undefined, userArgs: string): Promise<void> => {
      const persist = (value: string): Promise<void> =>
        mutate({ type: 'launch-choices', agent, patch, userArgs: value })
      if (agent === 'dsh') {
        const keepLatestArgs = patch !== undefined && userArgs === dshRenderedArgs
        return enqueueDsh(
          dshRenderedArgs,
          (latest) => (keepLatestArgs ? latest : userArgs),
          persist
        )
      }
      return persist(userArgs)
    }

  const bindRow = (
    agent: string,
    visible: boolean,
    renderedArgs: string,
    persist: (value: string) => void | Promise<void>
  ): {
    onSaveArgs: (value: string) => Promise<void>
    launchOverlay?: { editor?: React.ReactNode; argsDisabled?: boolean }
  } => ({
    onSaveArgs: (value: string) => trackSave(agent, value, persist),
    ...(agent === 'dsh'
      ? {
          launchOverlay: {
            argsDisabled: busy,
            editor: visible ? (
              <DshProfilePatchEditor
                argsText={renderedArgs}
                shell={dshStartupShell}
                onApplyArgs={(transform) => enqueueDsh(renderedArgs, transform, persist)}
              />
            ) : undefined
          }
        }
      : {})
  })
  return { busy, choiceSave, bindRow }
}
