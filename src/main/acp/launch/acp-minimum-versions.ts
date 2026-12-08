// Release-line floors the launch gate checks and Orca's own copies must reach; kept apart so both can import them.

// Verified release lines: 1.18.31 recordings and 2.0.14 private-child startup.
export const OPENCODE_MINIMUM_VERSIONS = ['1.18.31', '2.0.14'] as const

export const OPENCODE2_MINIMUM_VERSIONS = ['2.0.14'] as const

// Unified Grok 2.x retains Cursor's ACP entrypoint. Calendar versions, including 2025.x,
// must never inherit that lower numeric floor. The dated floor precedes the first verified
// ACP build by one day because its hash suffix is a prerelease.
export function cursorMinimumVersion(version: string): string {
  return Number(version.trim().replace(/^v/i, '').split('.')[0]) === 2 ? '2.0.13' : '2026.10.21'
}
