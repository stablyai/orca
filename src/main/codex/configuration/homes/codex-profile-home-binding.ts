import { createHash } from 'node:crypto'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'

/** Equality check for a profile catalog home; a launch must resolve its own home before comparing. */
export function codexProfileHomeBinding(home: string, accountId?: string | null): string {
  return createHash('sha256')
    .update('orca-codex-profile-home-v1\0')
    .update(
      JSON.stringify([
        normalizeRuntimePathForLocalPlatform(home, process.platform),
        accountId ?? null
      ])
    )
    .digest('hex')
}
