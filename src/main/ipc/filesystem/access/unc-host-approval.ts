import { extractUncShareHost, normalizeUncHostKey } from '../../../../shared/file-access/unc-host'
import { usesWindowsPaths } from '../../../filesystem/windows-entry-name'

const sessionApprovedUncHosts = new Set<string>()

export function approveUncHostForSession(host: string): void {
  const key = normalizeUncHostKey(host)
  if (key) {
    sessionApprovedUncHosts.add(key)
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
  sessionApprovedUncHosts.clear()
}
