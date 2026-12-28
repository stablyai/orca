import { baseModelId } from '#shared/agent-session/options/model-catalog/model-id-label'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { asPlainRecord } from '#shared/validation/plain-record'
import type { Store } from '../persistence/loading-store/store'
import { HEALTH_SAMPLE_RATE, isHealthSampled } from './event-sampling'

type Props = EventProps<'added_model_first_use'>
type Session = {
  store: Store
  isEnabled: () => boolean
  track: (name: 'added_model_first_use', props: Props) => boolean
}

let session: Session | null = null
/** Models Orca's list added to a Claude's own rows since this app started. */
const added = new Set<string>()

export const bindAddedModelFirstUse = (next: Session): void => void (session = next)
export const noteAddedModel = (id: string): void => void added.add(baseModelId(id))

/** Claude's own count of the models that answered; one it switched away from is not in it. */
export function claudeModelAnswered(model: string, result: Record<string, unknown>): boolean {
  const used = Object.keys(asPlainRecord(result.modelUsage) ?? {})
  return used.some((id) => baseModelId(id) === baseModelId(model))
}

/** The first ended try of each added model, once per install; remembered before it is sent. */
export function trackAddedModelFirstUse(model: string, outcome: Props['outcome']): void {
  const id = baseModelId(model)
  if (!added.has(id) || !session?.isEnabled()) {
    return
  }
  try {
    const { telemetry } = session.store.getSettings()
    const tried = telemetry?.addedModelsTried ?? []
    if (telemetry && isHealthSampled(telemetry.installId) && !tried.includes(id)) {
      session.store.updateSettings({
        telemetry: { ...telemetry, addedModelsTried: [...tried, id] }
      })
      session.track('added_model_first_use', { outcome, sample_rate: HEALTH_SAMPLE_RATE })
    }
  } catch {
    // Telemetry never breaks a chat.
  }
}
