export type WorkerLifecycleAdmission = Readonly<{
  fingerprint: string
  requireExisting: boolean
  receiptAttempted?: () => void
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
