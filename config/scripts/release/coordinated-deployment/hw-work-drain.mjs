const minimumWorkloads = [
  'terminalSessions',
  'nativeChats',
  'automationRuns',
  'orchestrationWorkers',
  'backgroundJobs',
  'externalJobs'
]

const maxEvidenceAgeMs = 5_000
const minStopBudgetMs = 120_000

/**
 * Accept only a fresh, authoritative snapshot taken under the incumbent's closed admission lease.
 * The host must keep that lease held until confirmed exit; this check does not acquire it.
 */
export function assertHwWorkDrained(expected, evidence, now = Date.now()) {
  for (const identity of ['deploymentId', 'incumbentId', 'leaseId']) {
    const value = expected?.[identity]
    if (typeof value !== 'string' || !value.trim() || evidence?.[identity] !== value) {
      throw new Error(`Drain evidence does not match ${identity}`)
    }
  }
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(evidence.observedAtMs) ||
    evidence.observedAtMs > now ||
    now - evidence.observedAtMs > maxEvidenceAgeMs ||
    !Number.isSafeInteger(evidence.admissionHeldUntilMs) ||
    evidence.admissionHeldUntilMs - now < minStopBudgetMs
  ) {
    throw new Error('Drain evidence is stale or the admission lease has too little time remaining')
  }
  if (!Array.isArray(expected.workloads) || !Array.isArray(evidence.workloads)) {
    throw new Error('Drain authority must identify all configured workload sources')
  }
  const required = new Set([...minimumWorkloads, ...expected.workloads])
  const seen = new Set()
  for (const report of evidence.workloads) {
    const workload = report?.workload
    if (typeof workload !== 'string' || !required.has(workload) || seen.has(workload)) {
      throw new Error('Drain evidence contains an unexpected or duplicate workload source')
    }
    if (report.admissionClosed !== true || report.inFlight !== 0) {
      throw new Error(`Workload ${workload} is not drained or its admission is not closed`)
    }
    seen.add(workload)
  }
  for (const workload of required) {
    if (!seen.has(workload)) {
      throw new Error(`Drain evidence is missing workload ${workload}`)
    }
  }
}
