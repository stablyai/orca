import { access } from 'node:fs/promises'

export function scheduleManagedDataAccountsCleanup(
  root: string,
  retryProvider: (provider: 'opencode' | 'devin') => Promise<void>
): void {
  void access(root).then(
    () => {
      for (const provider of ['opencode', 'devin'] as const) {
        void retryProvider(provider).catch(() => {
          console.warn(
            '[managed-data-accounts] Could not read accounts for private directory cleanup.'
          )
        })
      }
    },
    () => {}
  )
}
