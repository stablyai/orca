import { pageDraftRowBackend, type DurableDraftRowBackend } from './durable-draft-rows'

export function hostDraftBackend(_hostId: string, key: string): DurableDraftRowBackend {
  return pageDraftRowBackend(key)
}
