import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  JIRA_IMAGE_BUDGETS,
  JIRA_IMAGE_MAX_BYTES,
  JIRA_IMAGE_MAX_REFERENCES,
  createJiraImageReadSlots,
  takeFreeJiraImageReadSlot,
  type JiraImageKind
} from '../../../../shared/jira/jira-attachment-image'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { readRuntimeJiraImage } from './runtime-jira-image-client'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged
} from '../rpc/environment-revisions/runtime-environment-revision'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { decodeBase64Bytes } from '@/lib/base64-bytes'

const CACHE_TTL_MS = 30 * 60_000
const downloads = new PrioritySemaphore(3)
type ImageEntry = {
  url: string
  kind: JiraImageKind
  bytes: number
  users: number
  expiresAt: number
}
type PendingRead = { promise: Promise<void>; controller: AbortController; users: number }
const entries = new Map<string, ImageEntry>()
const pending = {
  attachment: new Map<string, PendingRead>(),
  avatar: new Map<string, PendingRead>()
}
const readSlots = createJiraImageReadSlots()
const invalidationListeners = new Set<(environmentId: string | null) => void>()
const disconnectedHosts = new Set<string>()
const lastHostStatusSequences = new Map<string, number>()
let expiryTimer: ReturnType<typeof setTimeout> | undefined

function imageOwner(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? target.environmentId : 'local'
}

function imageKey(target: RuntimeClientTarget, reference: string): string {
  const revision =
    target.kind === 'environment' ? getRuntimeEnvironmentRevision(target.environmentId) : 0
  return `${imageOwner(target)}::${revision ?? 0}::${reference}`
}

function removeEntry(key: string, entry: ImageEntry): void {
  URL.revokeObjectURL(entry.url)
  entries.delete(key)
}

function scheduleExpiry(): void {
  clearTimeout(expiryTimer)
  const expiresAt = Math.min(
    ...[...entries.values()].filter((entry) => entry.users === 0).map((entry) => entry.expiresAt)
  )
  expiryTimer = Number.isFinite(expiresAt)
    ? setTimeout(
        () => {
          removeExpired()
          scheduleExpiry()
        },
        Math.max(1, expiresAt - Date.now())
      )
    : undefined
}

function removeExpired(): void {
  for (const [key, entry] of entries) {
    if (entry.users === 0 && entry.expiresAt <= Date.now()) {
      removeEntry(key, entry)
    }
  }
}

function evictUnused(kind: JiraImageKind, requiredBytes = 0): boolean {
  removeExpired()
  const budget = JIRA_IMAGE_BUDGETS[kind]
  let count = 0
  let bytes = 0
  for (const entry of entries.values()) {
    if (entry.kind === kind) {
      count += 1
      bytes += entry.bytes
    }
  }
  const fits = (): boolean =>
    bytes + requiredBytes <= budget.maxCacheBytes && count < budget.maxCacheEntries
  for (const [key, entry] of entries) {
    if (fits()) {
      break
    }
    if (entry.kind !== kind || entry.users > 0) {
      continue
    }
    removeEntry(key, entry)
    count -= 1
    bytes -= entry.bytes
  }
  return fits()
}

function saveImage(key: string, blob: Blob, kind: JiraImageKind): boolean {
  if (!evictUnused(kind, blob.size)) {
    return false
  }
  entries.set(key, {
    url: URL.createObjectURL(blob),
    kind,
    bytes: blob.size,
    users: 0,
    expiresAt: Date.now() + CACHE_TTL_MS
  })
  scheduleExpiry()
  return true
}

function startRead(
  target: RuntimeClientTarget,
  reference: string,
  key: string,
  kind: JiraImageKind
): PendingRead {
  const { priority } = JIRA_IMAGE_BUDGETS[kind]
  const freeSlot = takeFreeJiraImageReadSlot(readSlots, kind)
  const controller = new AbortController()
  const promise = (async () => {
    const releaseSlot = freeSlot ?? (await readSlots[kind].acquire(priority, controller.signal))
    let release: (() => void) | undefined
    try {
      release = await downloads.acquire(priority, controller.signal)
      const blob = await readRuntimeJiraImage(target, reference, controller.signal)
      if (controller.signal.aborted || key !== imageKey(target, reference)) {
        return
      }
      if (!saveImage(key, blob, kind)) {
        throw new Error('Jira image cache is full.')
      }
    } finally {
      release?.()
      releaseSlot()
    }
  })().finally(() => {
    if (pending[kind].get(key)?.controller === controller) {
      pending[kind].delete(key)
    }
  })
  return { promise, controller, users: 0 }
}

export async function acquireJiraImageUrl(
  target: RuntimeClientTarget,
  reference: string,
  kind: JiraImageKind,
  signal: AbortSignal
): Promise<{ url: string; release: () => void }> {
  if (signal.aborted) {
    throw signal.reason
  }
  evictUnused(kind)
  const key = imageKey(target, reference)
  let entry = entries.get(key)
  if (!entry) {
    let owned = pending[kind].get(key)
    if (!owned || owned.controller.signal.aborted) {
      owned = startRead(target, reference, key, kind)
      pending[kind].set(key, owned)
    }
    owned.users += 1
    try {
      await waitForPromiseWithSignal(owned.promise, signal)
    } finally {
      owned.users -= 1
      if (owned.users === 0 && pending[kind].get(key) === owned) {
        owned.controller.abort()
      }
    }
    entry = entries.get(key)
  }
  if (!entry || signal.aborted) {
    throw new Error('Jira image is unavailable.')
  }
  entries.delete(key)
  entries.set(key, entry)
  entry.users += 1
  scheduleExpiry()
  const owned = entry
  let released = false
  return {
    url: owned.url,
    release: () => {
      if (released) {
        return
      }
      released = true
      owned.users -= 1
      evictUnused(owned.kind)
      scheduleExpiry()
    }
  }
}

export function migrateLegacyJiraImages(content: string, target: RuntimeClientTarget): string {
  let admitted = 0
  return content.replace(
    /(!\[(?:\\.|[^\\\]])*\]\()data:(image\/(?:png|jpeg|gif|webp|bmp|avif|tiff|x-icon));base64,([A-Za-z0-9+/=]+)(\))/g,
    (_url, prefix: string, mimeType: string, encoded: string, suffix: string) => {
      if (
        ++admitted > JIRA_IMAGE_MAX_REFERENCES ||
        encoded.length > Math.ceil(JIRA_IMAGE_MAX_BYTES / 3) * 4
      ) {
        return `${prefix}${suffix}`
      }
      try {
        const bytes = decodeBase64Bytes(encoded)
        if (bytes.byteLength === 0 || bytes.byteLength > JIRA_IMAGE_MAX_BYTES) {
          return `${prefix}${suffix}`
        }
        const reference = createBrowserUuid()
        const blob = new Blob([bytes], { type: mimeType })
        if (!saveImage(imageKey(target, reference), blob, 'attachment')) {
          return `${prefix}${suffix}`
        }
        return `${prefix}orca-jira-image://attachment/${reference}${suffix}`
      } catch {
        return `${prefix}${suffix}`
      }
    }
  )
}

export function hasCachedJiraImage(target: RuntimeClientTarget, reference: string): boolean {
  return entries.has(imageKey(target, reference))
}

export function onJiraImageCacheInvalidated(
  listener: (environmentId: string | null) => void
): () => void {
  invalidationListeners.add(listener)
  return () => invalidationListeners.delete(listener)
}

export function clearJiraImageCache(environmentId?: string): void {
  const prefix = environmentId ? `${environmentId}::` : null
  for (const [key, entry] of entries) {
    if (!prefix || key.startsWith(prefix)) {
      removeEntry(key, entry)
    }
  }
  for (const reads of Object.values(pending)) {
    for (const [key, download] of reads) {
      if (!prefix || key.startsWith(prefix)) {
        download.controller.abort()
        reads.delete(key)
      }
    }
  }
  scheduleExpiry()
  for (const listener of invalidationListeners) {
    listener(environmentId ?? null)
  }
}

export function observeJiraImageHostStatus(snapshot: RuntimeHostStatusSnapshot): void {
  if (
    getRuntimeEnvironmentRevision(snapshot.environmentId) !== snapshot.pairingRevision ||
    (lastHostStatusSequences.get(snapshot.environmentId) ?? -1) >= snapshot.sequence
  ) {
    return
  }
  lastHostStatusSequences.set(snapshot.environmentId, snapshot.sequence)
  if (snapshot.retired || snapshot.verification === 'blocked') {
    disconnectedHosts.delete(snapshot.environmentId)
    clearJiraImageCache(snapshot.environmentId)
  } else if (snapshot.transport === 'disconnected') {
    disconnectedHosts.add(snapshot.environmentId)
    clearJiraImageCache(snapshot.environmentId)
  } else if (
    snapshot.transport === 'ready' &&
    snapshot.verification === 'verified' &&
    disconnectedHosts.delete(snapshot.environmentId)
  ) {
    clearJiraImageCache(snapshot.environmentId)
  }
}

function forgetJiraImageHost(environmentId: string): void {
  disconnectedHosts.delete(environmentId)
  lastHostStatusSequences.delete(environmentId)
  clearJiraImageCache(environmentId)
}

onRuntimeEnvironmentsRetired((ids) => ids.forEach(forgetJiraImageHost))
onRuntimeEnvironmentRevisionsChanged((ids) => ids.forEach(forgetJiraImageHost))
