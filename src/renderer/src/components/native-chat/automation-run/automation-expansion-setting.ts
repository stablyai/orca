import { create } from 'zustand'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AutomationResultNote } from '#shared/bots/automations/bot-automation-result-note'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** Names one automation in `nativeChatExpandedAutomationResults`; two hosts can share an automation ID. */
export function automationExpansionKey(hostId: ExecutionHostId, automationId: string): string {
  return JSON.stringify([hostId, automationId])
}

/** Compared by content: every settings save replaces the list, which would rebuild the transcript. */
export function useExpandedAutomationResults(): readonly string[] | undefined {
  return useAppStoreKey(
    'settings',
    useShallow((settings) => settings?.nativeChatExpandedAutomationResults)
  )
}

/** The result with its run's pages. Without the run's own chat there is no folder to read them from. */
export function automationResultPages(
  note: AutomationResultNote,
  hasOwner: boolean
): string | undefined {
  return hasOwner && note.sessionId ? note.resultWithPages : undefined
}

/** Choices still being saved, shown on every box of their automation so the next click undoes them. */
export const usePendingExpansion = create<Record<string, { expanded: boolean } | undefined>>(
  () => ({})
)

// All rows edit one saved list. Read it only after the previous write has reached the store.
let expansionWrite = Promise.resolve()

async function saveExpansion(key: string, expanded: boolean): Promise<void> {
  const before = useAppStore.getState().settings?.nativeChatExpandedAutomationResults
  const others = (before ?? []).filter((other) => other !== key)
  try {
    await appStoreActions.updateSettingsOrThrow(
      { nativeChatExpandedAutomationResults: expanded ? [...others, key] : others },
      // A save of another setting can keep this one's settings from being published, so publish the list.
      ({ nativeChatExpandedAutomationResults: saved }) =>
        useAppStore.setState((state) =>
          state.settings?.nativeChatExpandedAutomationResults === before && state.settings
            ? { settings: { ...state.settings, nativeChatExpandedAutomationResults: saved } }
            : state
        )
    )
  } catch (error) {
    console.error('Failed to save the automation expansion preference:', error)
  }
}

export function setAutomationExpansion(key: string, expanded: boolean): void {
  const choice = { expanded }
  usePendingExpansion.setState({ [key]: choice })
  expansionWrite = expansionWrite
    .then(() => saveExpansion(key, expanded))
    .then(() => {
      // A newer click owns the box until its own save settles.
      if (usePendingExpansion.getState()[key] === choice) {
        usePendingExpansion.setState({ [key]: undefined })
      }
    })
}
