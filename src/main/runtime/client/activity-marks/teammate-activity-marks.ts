// A workspace teammate's own Activity marks on this host (teammate-rules.ts rule 6): one registry per Orca
// account over its own slot in the UI state, so their read, clear or unread never moves the owner's marks,
// and a change to theirs is told to them alone.
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { ACTIVITY_MARK_FIELDS } from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import {
  ActivityMarkRegistry,
  publishActivityMarkChanges,
  type MarkStore
} from './activity-mark-registry'

type MarksChanged = { type: 'activityMarksChanged'; accountId: string }

const registries = new WeakMap<object, Map<string, ActivityMarkRegistry>>()
const emitters = new WeakMap<object, (event: MarksChanged) => void>()

/** The account's slot read as the owner's three fields, so the registry reads it as it reads his. */
function slotView(ui: Readonly<PersistedUIState>, accountId: string): PersistedUIState {
  const slot = ui.teammateActivityMarks?.[accountId]
  return {
    ...ui,
    acknowledgedAgentsByPaneKey: slot?.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: slot?.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: slot?.manuallyUnreadTurnsByPaneKey
  }
}

function slotStore(store: MarkStore, accountId: string): MarkStore {
  const onUIChanged = store.onUIChanged?.bind(store)
  return {
    getUI: () => slotView(store.getUI(), accountId),
    updateUI: (updates) => {
      const all = store.getUI().teammateActivityMarks ?? {}
      const slot = { ...all[accountId] }
      for (const field of ACTIVITY_MARK_FIELDS) {
        if (field in updates) {
          slot[field] = updates[field]
        }
      }
      store.updateUI({ teammateActivityMarks: { ...all, [accountId]: slot } })
    },
    ...(onUIChanged
      ? { onUIChanged: (listener) => onUIChanged((ui) => listener(slotView(ui, accountId))) }
      : {})
  }
}

/** The teammate's own marks on this profile store, made on first use; null for a store without UI state. */
export function teammateActivityMarkRegistry(
  store: Partial<MarkStore>,
  accountId: string
): ActivityMarkRegistry | null {
  if (!store.getUI || !store.updateUI) {
    return null
  }
  let byAccount = registries.get(store)
  if (!byAccount) {
    byAccount = new Map()
    registries.set(store, byAccount)
  }
  let registry = byAccount.get(accountId)
  if (!registry) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getUI and updateUI were checked present just above.
    registry = new ActivityMarkRegistry(slotStore(store as MarkStore, accountId))
    registry.subscribe(() => emitters.get(store)?.({ type: 'activityMarksChanged', accountId }))
    byAccount.set(accountId, registry)
  }
  return registry
}

/** Tells paired devices that the owner's marks moved, and a teammate's streams that their own did
 *  (client-events delivers a teammate's notice to them alone). */
export function publishEveryonesActivityMarkChanges(
  store: Partial<MarkStore> | null | undefined,
  emit: (
    event: { type: 'activityMarksChanged'; accountId?: string },
    paneKeys?: ReadonlySet<string>
  ) => void
): void {
  publishActivityMarkChanges(store, emit)
  if (store) {
    emitters.set(store, emit)
  }
}
