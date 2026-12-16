import { AsyncLocalStorage } from 'node:async_hooks'
import { lstat, realpath } from 'node:fs/promises'
import { resolveEntryPath } from '../../filesystem/resolve-entry-path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

export { resolveEntryPath as resolveHookEntryPath }

// Settings listeners and nested Codex refreshes also perform cleanup during an uninstall.
export const hookRemovalApproval = new AsyncLocalStorage<
  (agent: string, paths: readonly string[]) => void
>()

export function withRollingBackup(target: string): string[] {
  return [target, `${target}.bak`]
}

export async function existingHookTarget(
  path: string,
  kind: 'entry' | 'config'
): Promise<string | null> {
  try {
    if (kind === 'entry') {
      const target = await resolveEntryPath(path)
      await lstat(target)
      return target
    }
    // The JSON writers follow a symlink at the leaf before replacing the file.
    return await realpath(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}
