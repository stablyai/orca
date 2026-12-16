import { stat } from 'node:fs/promises'
import type { AntigravityAccountService } from './native-account-service'

type VaultReader = Pick<AntigravityAccountService, 'readSelection'>

// Only definite absence permits usage to sample a direct login. A vault left with no saved
// accounts (removals keep the file) counts as absent, so it never reads agy's login on its own.
export async function probeAntigravityUsageVault<S extends VaultReader>(
  path: string,
  getService: () => Promise<S>
): Promise<
  { status: 'present'; service: S } | { status: 'missing' } | { status: 'error'; error: unknown }
> {
  try {
    await stat(path)
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return { status: 'missing' }
    }
    return { status: 'error', error }
  }
  try {
    const service = await getService()
    const { accountIds } = await service.readSelection()
    return accountIds.length > 0 ? { status: 'present', service } : { status: 'missing' }
  } catch (error) {
    return { status: 'error', error }
  }
}
