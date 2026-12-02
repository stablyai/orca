export type WorkerLifecycleAdmission = Readonly<{
  fingerprint: string
  requireExisting: boolean
  admit: (request: unknown) => void
  assertActive: () => void
  validateResponse?: (response: unknown) => void
}>

export function isWorkerLifecycleMethod(method: string): boolean {
  return [
    'orchestration.send',
    'orchestration.requestShow',
    'orchestration.check',
    'orchestration.ask'
  ].includes(method)
}
