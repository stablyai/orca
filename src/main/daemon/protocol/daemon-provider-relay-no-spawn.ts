export const PROVIDER_RELAY_DAEMON_NO_SPAWN_REASONS = [
  'daemon-not-accepting',
  'daemon-unsupported',
  'daemon-job-unavailable'
] as const

export type ProviderRelayDaemonNoSpawnReason =
  (typeof PROVIDER_RELAY_DAEMON_NO_SPAWN_REASONS)[number]

export function isProviderRelayDaemonNoSpawnReason(
  value: unknown
): value is ProviderRelayDaemonNoSpawnReason {
  return (
    typeof value === 'string' &&
    PROVIDER_RELAY_DAEMON_NO_SPAWN_REASONS.some((reason) => reason === value)
  )
}
