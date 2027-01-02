import type { AntigravityAccountVault } from '../../antigravity/accounts/native-account-store'

export function markAntigravityVaultAccountSignedOut(
  service: {
    runPromptFreeUsageOp: <T>(
      op: (deps: {
        store: {
          read: () => Promise<AntigravityAccountVault>
          write: (vault: AntigravityAccountVault) => Promise<void>
        }
        withVaultWrite?: <R>(op: () => Promise<R>) => Promise<R>
      }) => Promise<T>
    ) => Promise<T | undefined>
  },
  accountId: string,
  signedOutAt: number
): Promise<boolean | undefined> {
  return service.runPromptFreeUsageOp((d) =>
    (d.withVaultWrite ?? ((op: () => Promise<boolean>) => op()))(async () => {
      const latest = await d.store.read()
      const saved = latest.accounts.find((e) => e.id === accountId)
      if (!saved || saved.updatedAt > signedOutAt) {
        return false
      }
      if ((saved.signedOutAt ?? -1) < signedOutAt) {
        saved.signedOutAt = signedOutAt
        await d.store.write(latest)
      }
      return true
    })
  )
}
