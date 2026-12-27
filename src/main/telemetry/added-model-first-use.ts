import { withoutWindowSuffix } from '#shared/agent-session/options/model-catalog/model-id-label'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { Store } from '../persistence/loading-store/store'
import { HEALTH_SAMPLE_RATE, isHealthSampled } from './event-sampling'

type Outcome = EventProps<'added_model_first_use'>['outcome']

/** Models a picker here listed from Orca's list because the installed CLI did not. */
const added = new Set<string>()
type Track = (name: 'added_model_first_use', props: EventProps<'added_model_first_use'>) => boolean
let session: { store: Store; isEnabled: () => boolean; track: Track } | null = null

export function bindAddedModelFirstUse(store: Store, isEnabled: () => boolean, track: Track): void {
  session = { store, isEnabled, track }
}

export function noteAddedModel(id: string, isAdded: boolean): void {
  if (isAdded) {
    added.add(id)
  } else {
    added.delete(id)
  }
}

/** The first settled try of each added model, once per install; saved before it is sent. */
export function trackAddedModelFirstUse(model: string | undefined, outcome: Outcome): void {
  const id = model && withoutWindowSuffix(model)
  if (!id || !added.has(id) || !session?.isEnabled()) {
    return
  }
  const { store, track } = session
  try {
    const telemetry = store.getSettings().telemetry
    const used = telemetry?.addedModelsUsed ?? []
    if (!telemetry || !isHealthSampled(telemetry.installId) || used.includes(id)) {
      return
    }
    store.updateSettings({ telemetry: { ...telemetry, addedModelsUsed: [...used, id] } })
    track('added_model_first_use', { outcome, sample_rate: HEALTH_SAMPLE_RATE })
  } catch {
    // Telemetry never breaks a chat.
  }
}
