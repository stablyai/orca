import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { temporaryCheckoutArchiveRoot } from './native-chat-temporary-archive-git'
import type { TemporaryRecoveryArchiveStatus } from '../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

export async function readTemporaryRecoveryArchiveStatus(
  stateDirectory: string
): Promise<TemporaryRecoveryArchiveStatus | undefined> {
  const path = join(temporaryCheckoutArchiveRoot(stateDirectory), 'policy.json')
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile() || info.isSymbolicLink() || info.size > 4096) {
    return undefined
  }
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (
    !value ||
    typeof value !== 'object' ||
    !('sampledAt' in value) ||
    typeof value.sampledAt !== 'number' ||
    !('bytes' in value) ||
    typeof value.bytes !== 'number' ||
    !Number.isFinite(value.bytes) ||
    value.bytes < 0 ||
    !('budgetBytes' in value) ||
    typeof value.budgetBytes !== 'number' ||
    !Number.isFinite(value.budgetBytes) ||
    value.budgetBytes <= 0 ||
    !('retentionDays' in value) ||
    typeof value.retentionDays !== 'number' ||
    !Number.isFinite(value.retentionDays) ||
    value.retentionDays < 0 ||
    !('pending' in value) ||
    typeof value.pending !== 'boolean'
  ) {
    return undefined
  }
  return {
    sampledAt: value.sampledAt,
    bytes: value.bytes,
    budgetBytes: value.budgetBytes,
    retentionDays: value.retentionDays,
    pending: value.pending
  }
}
