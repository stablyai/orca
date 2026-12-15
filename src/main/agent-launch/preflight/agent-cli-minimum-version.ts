/** Ascending release floors, or a family selector for unrelated version lines. */
export type AgentCliMinimumVersionPolicy = readonly string[] | ((version: string) => string | null)

/** Arrays use the last floor at or below the release major, or the first floor for older majors. */
export function agentCliMinimumVersion(
  version: string,
  minimumVersions: AgentCliMinimumVersionPolicy
): string | null {
  if (typeof minimumVersions === 'function') {
    return minimumVersions(version)
  }
  const major = (value: string): number => Number(value.split('.')[0])
  return (
    minimumVersions.findLast((minimum) => major(minimum) <= major(version)) ??
    minimumVersions[0] ??
    null
  )
}
