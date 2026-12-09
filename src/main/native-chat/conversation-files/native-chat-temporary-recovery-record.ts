import type { TemporaryArchiveFile } from './native-chat-temporary-archive-files'
import type { TemporaryArchiveRef } from './native-chat-temporary-linked-checkout'

export type TemporaryPublishedBase = {
  url: string
  refs: { name: string; oid: string }[]
  localPaths: string[]
}

export type CompactTemporaryRecoveryRecord = {
  version: 2
  originalPath: string
  createdAt: number
  head: string
  headReference: string | null
  refs: TemporaryArchiveRef[]
  bases: TemporaryPublishedBase[]
  files: TemporaryArchiveFile[]
  deleted: string[]
  checkpoint: string
  bundle: string
  bundleDigest: string
}
