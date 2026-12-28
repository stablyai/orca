import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { setStructuredSessionSelectionOption } from '@/lib/agent-session/launch/structured-agent-session-launch-options'
import type { structuredSessionSelectionController } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { AUTO_COMPACT_WINDOW_OPTION_ID } from '#shared/agent-session/options/auto-compact-window'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { CaptureStructuredAgentSessionPresentation } from '../session/structured/writes/use-structured-agent-session-mutate'
import { autoCompactWindowPicksFor } from './auto-compact-window-picks'

/** This chat's auto-compact window as the context card shows and changes it. */
export type NativeChatAutoCompactWindow = {
  sessionId: string
  value: string
  /** The host's environment variable decides the window, so nothing here can. */
  environmentOverride: boolean
  /** False while this chat can't be written, such as before it is live. */
  writable: boolean
  saving: boolean
  pick: (value: string) => void
}

/** A launch setting, not a message option: it has its own sender and is never a new-chat default. */
export function useStructuredAgentSessionAutoCompactWindow({
  controller,
  support,
  target,
  sessionId,
  fence,
  capturePresentation,
  rereadOptions
}: {
  controller: ReturnType<typeof structuredSessionSelectionController>
  support: AgentSessionOptionsResult['autoCompactWindow']
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null
  capturePresentation?: CaptureStructuredAgentSessionPresentation
  rereadOptions: () => void
}): NativeChatAutoCompactWindow | undefined {
  const picks = autoCompactWindowPicksFor(controller)
  const { picked, saving } = useSyncExternalStore(picks.subscribe, picks.getSnapshot)
  const pick = useCallback(
    (value: string): void => {
      if (fence === null) {
        return
      }
      const presents = capturePresentation?.()
      picks.pick({
        value,
        send: (next) =>
          controller
            .request((options) =>
              setStructuredSessionSelectionOption(
                target,
                sessionId,
                fence,
                AUTO_COMPACT_WINDOW_OPTION_ID,
                next,
                options
              )
            )
            // The chat closed or its host was removed: nothing is left to tell.
            .catch(() => ({ kind: 'superseded' as const })),
        settled: (outcome) => {
          if (
            (outcome.kind === 'refused' || outcome.kind === 'unknown') &&
            outcome.failure &&
            (presents?.() ?? true)
          ) {
            toast.error(agentSessionWriteFailureText(outcome.failure, 'option'))
          }
          rereadOptions()
        }
      })
    },
    [picks, controller, target, sessionId, fence, capturePresentation, rereadOptions]
  )
  const saved = support?.value
  const environmentOverride = support?.environmentOverride === true
  const writable = fence !== null
  return useMemo(
    () =>
      saved === undefined
        ? undefined
        : {
            sessionId,
            value: picked ?? saved,
            environmentOverride,
            writable,
            saving,
            pick
          },
    [saved, sessionId, picked, environmentOverride, writable, saving, pick]
  )
}
