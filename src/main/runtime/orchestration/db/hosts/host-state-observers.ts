/** A host's stored facts or this coordinator's placed needs there changed: its room may differ. */
type Observer = (environmentId: string) => void

const observers = new Set<Observer>()

export function onHostStateWritten(observer: Observer): () => void {
  observers.add(observer)
  return () => observers.delete(observer)
}

export function noteHostStateWritten(environmentId: string): void {
  for (const observer of observers) {
    try {
      observer(environmentId)
    } catch (error) {
      console.warn('[orchestration] a host state observer failed', environmentId, error)
    }
  }
}
