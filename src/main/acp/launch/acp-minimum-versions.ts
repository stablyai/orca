// Release-line floors the launch gate checks and Orca's own copies must reach; kept apart so both can import them.

// Verified release lines: 1.18.31 recordings and 2.0.14 private-child startup.
export const OPENCODE_MINIMUM_VERSIONS = ['1.18.31', '2.0.14'] as const

export const OPENCODE2_MINIMUM_VERSIONS = ['2.0.14'] as const

function majorVersion(version: string): number {
  const head = version.trim().replace(/^v/i, '').split('.')[0] ?? ''
  return /^\d+$/.test(head) ? Number(head) : Number.NaN
}

// Legacy Cursor builds use YYYY.MM.DD calendar versions; the unified Grok CLI uses 2.x+ semver.
export function isUnifiedCursorVersion(version: string): boolean {
  const major = majorVersion(version)
  return major >= 2 && major < 2000
}

// Unified 2.x+ retains Cursor's ACP entrypoint; calendar builds (including 2025.x) keep the dated
// floor, which precedes the first verified ACP build by one day because its hash is a prerelease.
export function cursorMinimumVersion(version: string): string {
  return isUnifiedCursorVersion(version) ? '2.0.13' : '2026.10.21'
}
