import { useCallback, useImperativeHandle, useRef, type Ref } from 'react'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import {
  steppedEffortLevel,
  type StepEffort
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'

export type AgentLaunchPickerEffortStep = {
  /** The new chat's effort, stepped through `stepEffortRef` while the menu is closed. */
  effort?: SessionOptionDescriptor
  /** The model that effort belongs to. */
  chatModel?: SessionOptionDescriptor
  stepEffortRef?: Ref<StepEffort>
}

/** Steps a new chat's effort without opening its picker; returns a recorder for each menu pick. */
export function useAgentLaunchPickerEffortStep(
  { effort, stepEffortRef }: Pick<AgentLaunchPickerEffortStep, 'effort' | 'stepEffortRef'>,
  entry: AgentPickerEntry | undefined,
  draft: AgentPickerDraft | undefined,
  blocked: boolean | undefined,
  onPick: (
    agent: AgentPickerEntry['agent'],
    draft: AgentPickerDraft,
    entry: AgentPickerEntry
  ) => void
): (entry: AgentPickerEntry) => void {
  const picked = useRef<AgentPickerEntry | null>(null)
  useImperativeHandle(stepEffortRef, () => (direction) => {
    const next = steppedEffortLevel(effort, direction)
    if (next === undefined || !entry || !draft || blocked) {
      return false
    }
    if (next !== null) {
      // The closed picker reads no listing, so keep the one the last pick came from.
      const from =
        picked.current?.agent === entry.agent && picked.current.ownerKey === entry.ownerKey
          ? picked.current
          : entry
      onPick(
        entry.agent,
        applyAgentPickerEdit(
          from,
          { ...draft, surface: 'chat' },
          { kind: 'choice', patch: { options: { effort: next } } }
        ),
        from
      )
    }
    return true
  })
  return useCallback((from) => {
    picked.current = from
  }, [])
}
