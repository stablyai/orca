import { temporaryArchiveOid } from './native-chat-temporary-archive-git'
import { temporaryPublishedUrl } from './native-chat-temporary-published-bases'
import type {
  CompactTemporaryRecoveryRecord,
  TemporaryPublishedBase
} from './native-chat-temporary-recovery-record'
import type { TemporaryArchiveFile } from './native-chat-temporary-archive-files'
import type { TemporaryArchiveRef } from './native-chat-temporary-linked-checkout'

function file(value: unknown): value is TemporaryArchiveFile {
  return (
    !!value &&
    typeof value === 'object' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'mode' in value &&
    typeof value.mode === 'number' &&
    Number.isInteger(value.mode) &&
    value.mode >= 0 &&
    value.mode <= 511 &&
    'kind' in value &&
    ['file', 'directory', 'symlink'].some((kind) => kind === value.kind) &&
    'identity' in value &&
    typeof value.identity === 'string' &&
    (!('digest' in value) ||
      (typeof value.digest === 'string' && /^[0-9a-f]{64}$/.test(value.digest))) &&
    (!('target' in value) || typeof value.target === 'string')
  )
}
function ref(value: unknown): value is TemporaryArchiveRef {
  return (
    !!value &&
    typeof value === 'object' &&
    'name' in value &&
    typeof value.name === 'string' &&
    /^refs\/[^\s]+$/.test(value.name) &&
    'oid' in value &&
    typeof value.oid === 'string' &&
    /^[0-9a-f]{40}$/.test(value.oid) &&
    'symbolic' in value &&
    typeof value.symbolic === 'string' &&
    (!value.symbolic || /^refs\/[^\s]+$/.test(value.symbolic))
  )
}
function base(value: unknown): value is TemporaryPublishedBase {
  return (
    !!value &&
    typeof value === 'object' &&
    'url' in value &&
    typeof value.url === 'string' &&
    temporaryPublishedUrl(value.url) &&
    'localPaths' in value &&
    Array.isArray(value.localPaths) &&
    value.localPaths.every((path: unknown) => typeof path === 'string') &&
    'refs' in value &&
    Array.isArray(value.refs) &&
    value.refs.every(
      (entry: unknown) =>
        !!entry &&
        typeof entry === 'object' &&
        'oid' in entry &&
        typeof entry.oid === 'string' &&
        /^[0-9a-f]{40}$/.test(entry.oid) &&
        'name' in entry &&
        typeof entry.name === 'string' &&
        /^refs\/heads\/[^\s]+$/.test(entry.name)
    )
  )
}

export function parseCompactTemporaryRecoveryRecord(
  value: unknown
): CompactTemporaryRecoveryRecord {
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    value.version !== 2 ||
    !('originalPath' in value) ||
    typeof value.originalPath !== 'string' ||
    !('createdAt' in value) ||
    typeof value.createdAt !== 'number' ||
    !Number.isFinite(value.createdAt) ||
    !('head' in value) ||
    typeof value.head !== 'string' ||
    (value.head !== '' && !temporaryArchiveOid.test(value.head)) ||
    !('headReference' in value) ||
    (value.headReference !== null &&
      (typeof value.headReference !== 'string' ||
        !/^refs\/heads\/[^\s]+$/.test(value.headReference))) ||
    !('checkpoint' in value) ||
    typeof value.checkpoint !== 'string' ||
    !temporaryArchiveOid.test(value.checkpoint) ||
    !('bundle' in value) ||
    typeof value.bundle !== 'string' ||
    !/^records\/[0-9a-f-]{36}\/work\.bundle$/.test(value.bundle) ||
    !('bundleDigest' in value) ||
    typeof value.bundleDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.bundleDigest) ||
    !('files' in value) ||
    !Array.isArray(value.files) ||
    !value.files.every(file) ||
    !('deleted' in value) ||
    !Array.isArray(value.deleted) ||
    !value.deleted.every((path: unknown) => typeof path === 'string') ||
    !('refs' in value) ||
    !Array.isArray(value.refs) ||
    !value.refs.every(ref) ||
    value.refs.length > 20_000 ||
    !('bases' in value) ||
    !Array.isArray(value.bases) ||
    !value.bases.every(base)
  ) {
    throw new Error('Invalid compact recovery record')
  }
  return {
    version: 2,
    originalPath: value.originalPath,
    createdAt: value.createdAt,
    head: value.head,
    headReference: value.headReference,
    checkpoint: value.checkpoint,
    bundle: value.bundle,
    bundleDigest: value.bundleDigest,
    files: value.files,
    deleted: value.deleted,
    refs: value.refs,
    bases: value.bases
  }
}
