import { useEffect } from 'react'
import { subscribeHostModelCatalogSnapshots } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { createAgentPickerInventorySource } from '../agent-picker-inventory-source'
import {
  useListedAgentPickerAnswer,
  useSavedAgentPickerAnswers,
  withSavedAgentPickerAnswers
} from './agent-picker-saved-answers'

/** What a closed picker reads: nothing, the host's saved lists, or also a fresh one for the selected
 *  agent, as only that says which model it starts on. */
export type ClosedAgentPickerReads = false | 'saved' | 'selected'

/** `namesModel` is false when the button can't name one; a chat's form names its own, and a chosen
 *  model needs no listing. */
export function closedAgentPickerReads(
  modelPicker: boolean,
  namesModel: boolean,
  value: AgentPickerDraft | undefined
): ClosedAgentPickerReads {
  if (!modelPicker) {
    return false
  }
  return namesModel && value?.surface !== 'chat' && !value?.choices.model ? 'selected' : 'saved'
}

/** Keeps a closed picker's entries on what its host last listed. */
export function useClosedAgentPickerInventory({
  reads,
  source,
  entries,
  selected,
  executionHostId,
  worktree,
  savedOnly,
  listsOnHost
}: {
  /** False while the menu is open or its view is hidden. */
  reads: ClosedAgentPickerReads
  source: ReturnType<typeof createAgentPickerInventorySource>
  entries: AgentPickerEntry[]
  selected: AgentPickerEntry['agent'] | undefined
  executionHostId: string | undefined
  worktree: string | undefined
  /** The host answers saved lists without starting an agent. */
  savedOnly: boolean
  listsOnHost: (entry: AgentPickerEntry) => boolean
}): void {
  const shows = reads !== false
  useEffect(() => {
    if (!shows) {
      return
    }
    const show = (): void =>
      source.publish(withSavedAgentPickerAnswers(entries, executionHostId, worktree))
    // An answer may have arrived since the render that made this source.
    show()
    return subscribeHostModelCatalogSnapshots(show)
  }, [shows, source, entries, executionHostId, worktree])
  const listed = entries.filter(
    (entry) => entry.catalogRead !== 'unsupported' && listsOnHost(entry)
  )
  useSavedAgentPickerAnswers(
    shows && savedOnly,
    executionHostId,
    worktree,
    listed.flatMap((entry) => (entry.surfaces.length ? [entry.agent] : []))
  )
  useListedAgentPickerAnswer(
    reads === 'selected'
      ? listed.find(
          (entry) => entry.agent === selected && !entry.defaultsPending && !entry.terminal.model
        )?.agent
      : undefined,
    executionHostId,
    worktree
  )
}
