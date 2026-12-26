/** Shares one copied-address check per account; only a finished one stays cached. */
export function sharedAddressCheck(
  checks: Map<string, Promise<string>>,
  id: string,
  check: () => Promise<string>
): Promise<string> {
  const existing = checks.get(id)
  if (existing) {
    return existing
  }
  const job = check().catch(() => 'retry')
  checks.set(id, job)
  void job.then((status) => {
    if (status !== 'done' && checks.get(id) === job) {
      checks.delete(id)
    }
  })
  return job
}
