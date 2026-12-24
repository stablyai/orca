import { extractUncShareHost, normalizeUncHostKey } from '../../../../shared/file-access/unc-host'
import { usesWindowsPaths } from '../../../filesystem/windows-entry-name'

const sessionApprovedUncHosts = new Set<string>()
let uncHostApprovalRevision = 0

export function getUncHostApprovalRevision(): number {
  return uncHostApprovalRevision
}

export function getSessionApprovedUncHosts(): readonly string[] {
  return [...sessionApprovedUncHosts]
}

export function approveUncHostForSession(host: string): void {
  const key = normalizeUncHostKey(host)
  if (key && !sessionApprovedUncHosts.has(key)) {
    sessionApprovedUncHosts.add(key)
    uncHostApprovalRevision += 1
  }
}

export function approveUncPathForSession(filePath: string): void {
  if (!usesWindowsPaths()) {
    return
  }
  const host = extractUncShareHost(filePath)
  if (host) {
    approveUncHostForSession(host)
  }
}

export function approveUncPathsForSession(paths: readonly string[]): void {
  if (!usesWindowsPaths()) {
    return
  }
  for (const filePath of paths) {
    approveUncPathForSession(filePath)
  }
}

export function isApprovedUncHost(host: string, persistedHosts?: readonly string[]): boolean {
  const key = normalizeUncHostKey(host)
  if (!key) {
    return false
  }
  if (sessionApprovedUncHosts.has(key)) {
    return true
  }
  if (!persistedHosts || persistedHosts.length === 0) {
    return false
  }
  return persistedHosts.some((entry) => normalizeUncHostKey(entry) === key)
}

export function clearApprovedUncHostsForTest(): void {
  if (sessionApprovedUncHosts.size > 0) {
    sessionApprovedUncHosts.clear()
    uncHostApprovalRevision += 1
  }
}
