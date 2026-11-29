// Shared seeded, credential-free harness for the generation store failure suites.
import { sha256 } from '@noble/hashes/sha256'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import type { MobileWebBundleFetchResult } from '../../transport/web-bundle/mobile-web-bundle-fetch'
import {
  createFakeGenerationFileSystem,
  FAKE_GENERATION_ROOT,
  type FakeGenerationFileSystem
} from './generation-file-system-fake'
import { createGenerationStore, type GenerationStore } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'
import { deriveHostCacheKey } from './host-cache-key'

export const HOST = 'host-a'
export const KEY = deriveHostCacheKey(HOST)
export const at = (path: string): string => `${FAKE_GENERATION_ROOT}/${KEY}/${path}`

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// A real, verifiable one-asset build; the label makes its digest differ.
export function build(label: string): MobileWebBundleFetchResult {
  const bytes = new TextEncoder().encode(`<p>${label}</p>`)
  const assets = [
    {
      path: 'index.html',
      sha256: toHex(sha256(bytes)),
      byteLength: bytes.byteLength,
      contentType: 'text/html'
    }
  ]
  return {
    manifest: {
      schemaVersion: 1,
      buildId: computeMobileWebBundleId(assets),
      minCompatibleRuntimeProtocolVersion: 0,
      runtimeProtocolVersion: 1,
      pageVersion: 1,
      entrypoint: 'index.html',
      totalBytes: bytes.byteLength,
      assets
    },
    assets: new Map([['index.html', bytes]]),
    reused: [],
    totalBytes: bytes.byteLength,
    elapsedMs: 0
  }
}

export type Op = 'delete' | 'list' | 'fileExists' | 'moveDirectory' | 'readText'

// Injects failures and counts calls around the shared fake disk.
export function faulty(base: FakeGenerationFileSystem) {
  const calls: { op: Op; uri: string }[] = []
  const failing = new Map<Op, (uri: string) => boolean>()
  const missing = new Set<string>()
  const guard = (op: Op, uri: string): void => {
    calls.push({ op, uri })
    if (failing.get(op)?.(uri) === true) {
      throw new Error(`simulated ${op} failure`)
    }
  }
  const fs: GenerationFileSystem = {
    ...base,
    list: async (uri) => (guard('list', uri), base.list(uri)),
    delete: async (uri) => (guard('delete', uri), base.delete(uri)),
    fileExists: async (uri) => (
      guard('fileExists', uri),
      missing.has(uri) ? false : base.fileExists(uri)
    ),
    moveDirectory: async (from, to) => (guard('moveDirectory', from), base.moveDirectory(from, to)),
    readText: async (uri) => (guard('readText', uri), base.readText(uri))
  }
  return {
    fs,
    calls,
    fail: (op: Op, when: ((uri: string) => boolean) | null) =>
      when === null ? failing.delete(op) : failing.set(op, when),
    // Report a file as absent without deleting it.
    hide: (uri: string) => missing.add(uri),
    count: (op: Op, uri: string) =>
      calls.filter((call) => call.op === op && call.uri === uri).length
  }
}

export function setup(disk = createFakeGenerationFileSystem()) {
  const harness = faulty(disk)
  const store = createGenerationStore({ fileSystem: harness.fs })
  return { disk, harness, store }
}

export async function commitActive(store: GenerationStore, label: string) {
  const staged = await store.stageGeneration(KEY, build(label))
  return store.commitGeneration(staged)
}

export async function deferStage(store: GenerationStore, label: string) {
  const staged = await store.stageGeneration(KEY, build(label))
  await store.deferCommit(staged)
  return staged
}

export const idOf = (label: string): string => build(label).manifest.buildId
export const stageDir = (label: string): string => at(`tmp/${idOf(label)}`)
export const activeManifest = (label: string): string =>
  at(`generations/${idOf(label)}/manifest.json`)

export async function failures(store: GenerationStore) {
  return (await store.readUpdateFailures()).filter((entry) => entry.hostId === HOST)
}
