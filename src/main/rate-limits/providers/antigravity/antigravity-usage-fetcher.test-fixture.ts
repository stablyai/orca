export const hostProbe = {
  resolveEnvironment: async () => ({ PATH: '/usr/bin', NO_PROXY: 'corp.internal' }),
  checkCredentialPresence: async () => 'present' as const,
  platform: 'darwin' as const,
  now: () => 1_700_000_000_000
}

export function okUsageEnvelope(remainingFraction = 0.5): string {
  return JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: remainingFraction,
                reset_time: '2026-12-07T00:00:00Z',
                disabled: false
              }
            ]
          }
        ]
      }
    }
  })
}
