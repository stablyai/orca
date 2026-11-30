import { session } from 'electron'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import { getBrowserExtensionInstallStore } from '../installation/browser-extension-install-store'
import { clearBrowserExtensionProfileSessionData } from './browser-extension-data-removal'

const RETIRED_PROFILES_FILE = 'retired-profile-storage.json'
const queuedThisRun = new Set<string>()
let cleanup: Promise<void> | null = null
let mutationQueue: Promise<void> = Promise.resolve()

function retiredProfilesPath(): string {
  return join(getBrowserExtensionInstallStore().root, RETIRED_PROFILES_FILE)
}

async function readRetiredProfiles(): Promise<Set<string>> {
  try {
    const raw: unknown = JSON.parse(await readFile(retiredProfilesPath(), 'utf8'))
    if (
      !Array.isArray(raw) ||
      !raw.every(
        (value) => typeof value === 'string' && /^persist:orca-[A-Za-z0-9_-]+$/.test(value)
      )
    ) {
      throw new Error('Invalid retired extension profile partitions')
    }
    return new Set(raw)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return new Set()
    }
    throw error
  }
}

async function writeRetiredProfiles(partitions: ReadonlySet<string>): Promise<void> {
  const target = retiredProfilesPath()
  if (partitions.size === 0) {
    await rm(target, { force: true })
  } else {
    await mkdir(dirname(target), { recursive: true })
    await writeFileDurable(durableWriteTempPath(target), target, JSON.stringify([...partitions]))
  }
}

function enqueueRetiredProfilesMutation(mutate: (partitions: Set<string>) => void): Promise<void> {
  const next = mutationQueue
    .catch(() => {})
    .then(async () => {
      const pending = await readRetiredProfiles()
      mutate(pending)
      await writeRetiredProfiles(pending)
    })
  mutationQueue = next.catch(() => {})
  return next
}

/** Chromium keeps native settings databases open until quit, including unloaded extensions. */
export async function retireBrowserExtensionProfileStorage(
  sess: Electron.Session,
  partition: string
): Promise<void> {
  try {
    await enqueueRetiredProfilesMutation((pending) => {
      pending.add(partition)
    })
    queuedThisRun.add(partition)
  } finally {
    await clearBrowserExtensionProfileSessionData(sess)
  }
}

/** Runs even with extensions off, before a newly launched process opens their settings databases. */
export function removeRetiredBrowserExtensionProfileStorage(): Promise<void> {
  cleanup ??= (async () => {
    const pending = await readRetiredProfiles()
    for (const partition of pending) {
      if (queuedThisRun.has(partition)) {
        continue
      }
      await clearBrowserExtensionProfileSessionData(session.fromPartition(partition))
      // Preserve retirements queued while asynchronous storage clearing was running.
      await enqueueRetiredProfilesMutation((current) => {
        current.delete(partition)
      })
    }
  })()
  return cleanup
}
