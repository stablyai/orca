import { useEffect } from 'react'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'
import {
  harnessSwitcherValue,
  runningAgentPickWrites
} from './native-chat-harness-switcher-options'

/** A model picked for the running agent before its model row could be set. */
export type HeldModelPick = { entry: AgentPickerEntry; model: string; label: string }

/** Unset only until the session answers; an agent-chosen (Auto) or signed-out row never settles. */
export function modelRowStillLoading(row: SessionOptionDescriptor): boolean {
  return (
    !row.settable &&
    row.kind.type === 'select' &&
    !row.kind.placeholder &&
    (row.disabledReason === 'available-after-session-start' ||
      row.disabledReason === 'models-loading')
  )
}

export function sessionOptionNeedsWrite(
  row: SessionOptionDescriptor,
  value: SessionOptionValue
): boolean {
  return (
    row.valueSource === 'unknown' ||
    row.valueSource === 'default' ||
    (row.fallbackModel ?? row.kind.currentValue) !== value
  )
}

export function withHeldModel(
  row: SessionOptionDescriptor,
  held: HeldModelPick | null
): SessionOptionDescriptor {
  if (!held || row.kind.type !== 'select') {
    return row
  }
  const { choices } = row.kind
  return {
    ...row,
    fallbackModel: undefined,
    valueSource: 'dispatched',
    kind: {
      ...row.kind,
      currentValue: held.model,
      choices: choices.some((choice) => choice.value === held.model)
        ? choices
        : [...choices, { value: held.model, label: held.label }]
    }
  }
}

/** Keeps a model pick with its chat until the row can be set, then makes it as a live pick once. */
export function useHeldModelPick({
  agent,
  model,
  snapshot,
  onSet
}: {
  agent: string | undefined
  model: SessionOptionDescriptor | undefined
  snapshot: readonly SessionOptionDescriptor[]
  onSet: (row: SessionOptionDescriptor, value: SessionOptionValue) => void
}): [HeldModelPick | null, (pick: HeldModelPick) => void] {
  const [held, setHeld, readHeld] = useNativeChatViewGuard<HeldModelPick | null>(
    'held-model-pick',
    null
  )
  useEffect(() => {
    // Read again: another view of the tab may have made the pick already.
    if (!held || readHeld() !== held) {
      return
    }
    const sameAgent = held.entry.agent === agent
    if (sameAgent && (!model || modelRowStillLoading(model))) {
      return
    }
    setHeld(null)
    const live = harnessSwitcherValue(undefined, held.entry.agent, snapshot)
    if (!sameAgent || !model?.settable || !live) {
      return
    }
    const draft = applyAgentPickerEdit(held.entry, live, {
      kind: 'choice',
      patch: { model: held.model }
    })
    for (const [row, value] of runningAgentPickWrites(draft, held.entry, model, snapshot, true)) {
      if (sessionOptionNeedsWrite(row, value)) {
        onSet(row, value)
      }
    }
  }, [held, readHeld, setHeld, agent, model, snapshot, onSet])
  return [held, setHeld]
}
