/** Process-lifetime agent cookie approvals keyed by `(route partition, profileId, source, site)`. */
const approvedKeys = new Set<string>()
const partitionInvalidations = new Map<string, number>()
const key = (partition: string, profileId: string, sourceKey: string, site: string): string =>
  `${partition}\0${profileId}\0${sourceKey}\0${site}`

export const agentCookieApprovalGeneration = (partition: string): number =>
  partitionInvalidations.get(partition) ?? 0

export function unapprovedAgentCookieSites(
  partition: string,
  profileId: string,
  sourceKey: string,
  sites: readonly string[]
): string[] {
  const seen = new Set<string>()
  return sites.filter(
    (s) =>
      !seen.has(s) &&
      !approvedKeys.has(key(partition, profileId, sourceKey, s)) &&
      Boolean(seen.add(s))
  )
}

export const approveAgentCookieSites = (
  partition: string,
  profileId: string,
  sourceKey: string,
  sites: readonly string[]
): void =>
  sites.forEach((site) => void approvedKeys.add(key(partition, profileId, sourceKey, site)))

export const forgetAgentCookieApprovalsForPartition = (partition: string): void => {
  partitionInvalidations.set(partition, agentCookieApprovalGeneration(partition) + 1)
  approvedKeys.forEach((entry) => {
    if (entry.startsWith(`${partition}\0`)) {
      approvedKeys.delete(entry)
    }
  })
}

export const resetAgentCookieApprovalsForTest = (): void => {
  approvedKeys.clear()
  partitionInvalidations.clear()
}
