import { recordBrowserExtensionInstalled } from '../../../telemetry/browser-extensions-banner'
import { startBrowserExtensionsForSettings } from '../profile-sessions/browser-extension-idle-profiles'
import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { InstalledBrowserExtension } from '#shared/browser/extensions/browser-extension-types'
import { BROWSER_EXTENSION_ORIGINAL_MANIFEST_FILE } from '#shared/browser/extensions/browser-extension-worker-api'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  readBrowserExtensionArchive,
  writeBrowserExtensionArchive
} from './browser-extension-archive'
import type { VerifiedCrx } from './browser-extension-crx'
import { getBrowserExtensionInstallStore } from './browser-extension-install-store'
import {
  forgetPreparedBrowserExtensionDirectory,
  refuseOrcaFileCollisions
} from './browser-extension-load-directory'
import {
  summarizeBrowserExtensionManifest,
  type BrowserExtensionManifestSummary
} from './browser-extension-manifest'
import { readBrowserExtensionManifestViaWorker } from './browser-extension-manifest-client'
import { summarizeManifestPermissions } from '../permissions/browser-extension-permission-summary'
import type { BrowserExtensionAccessLists as BrowserExtensionPermissionSummary } from '#shared/browser/extensions/browser-extension-permission-warnings'
import {
  forgetHeldBrowserExtensionUpdate,
  getHeldBrowserExtensionUpdate
} from '../web-store/browser-extension-held-updates'
import { notifyBrowserExtensionListChanged } from './browser-extension-list-changes'
import { withExtensionEnabled } from '../profile-sessions/browser-extension-profile-enablement'
import {
  browserExtensionSourceProfileId,
  loadBrowserExtensionWhereProfileRuns
} from '../profile-sessions/browser-extension-route-profiles'
import { reloadBrowserExtensionWhereEnabled } from '../profile-sessions/browser-extension-profile-reload'
import {
  loadBrowserExtensionIntoProfile,
  unloadBrowserExtensionEverywhere
} from '../profile-sessions/browser-extension-session-loader'

/**
 * The one install path for store extensions: the store page, Settings and updates all stage a
 * verified CRX here, then commit it side by side with any installed version.
 */

const VERSION_PATTERN = /^\d+(\.\d+){0,3}$/
const STAGING_PREFIX = '.staging-'

export type StagedWebStoreExtension = {
  extensionId: string
  version: string
  /** Temporary folder under `<root>/<id>/` until commit renames it to `<version>/`. */
  directory: string
  summary: BrowserExtensionManifestSummary
  access: BrowserExtensionPermissionSummary
}

function parseManifest(data: Uint8Array): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(data).toString('utf8').replace(/^﻿/, ''))
  } catch {
    throw new Error('Extension package has an unreadable manifest')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Extension package has an unreadable manifest')
  }
  const manifest = Object.fromEntries(Object.entries(parsed))
  if (typeof manifest.version !== 'string' || !VERSION_PATTERN.test(manifest.version)) {
    throw new Error('Extension package has an invalid version')
  }
  return manifest
}

/** Unpacks a verified CRX into a staging folder and reads what the prompt needs. */
export async function stageWebStoreExtension(
  crx: VerifiedCrx,
  source: 'webstore' | 'update' = 'webstore'
): Promise<StagedWebStoreExtension> {
  const entries = await readBrowserExtensionArchive(crx.archive)
  const manifestEntry = entries.find((entry) => entry.path === 'manifest.json')
  if (!manifestEntry) {
    throw new Error('Extension package has no manifest')
  }
  const manifest = parseManifest(manifestEntry.data)
  // Why: Electron derives an unpacked extension's id from manifest.key, so it matches the store id.
  manifest.key = crx.publicKey.toString('base64')
  const directory = join(
    getBrowserExtensionInstallStore().root,
    crx.extensionId,
    `${STAGING_PREFIX}${randomUUID()}`
  )
  try {
    await writeBrowserExtensionArchive(
      entries.filter((entry) => entry !== manifestEntry),
      directory
    )
    // Why here: once Orca's own files are written, a package file at their paths can't be told apart.
    await refuseOrcaFileCollisions(directory, manifest)
    const manifestText = JSON.stringify(manifest, null, 2)
    await writeFile(join(directory, 'manifest.json'), manifestText)
    // Why written here: the manifest Orca later loads is always the one this prompt shows.
    await writeFile(join(directory, BROWSER_EXTENSION_ORIGINAL_MANIFEST_FILE), manifestText)
    return {
      extensionId: crx.extensionId,
      version: String(manifest.version),
      directory,
      // The verified manifest remains authoritative if the optional metadata worker can't read its staged copy.
      summary: await readBrowserExtensionManifestViaWorker(directory, source).catch(() =>
        summarizeBrowserExtensionManifest(manifest)
      ),
      access: summarizeManifestPermissions(manifest)
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function discardStagedWebStoreExtension(
  staged: StagedWebStoreExtension
): Promise<void> {
  await rm(staged.directory, { recursive: true, force: true })
}

function isOwnedVersionFolder(extensionId: string, path: string): boolean {
  const owned = resolve(getBrowserExtensionInstallStore().root, extensionId)
  const rel = relative(owned, resolve(path))
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * Moves a staged version into `<root>/<id>/<version>/`, records it, reloads it wherever it is on,
 * turns it on in `enableInProfileId`, and only then deletes the version it replaced.
 */
export async function commitStagedWebStoreExtension(
  staged: StagedWebStoreExtension,
  enableInProfileId: string | null,
  options?: { notifyListChanged?: boolean }
): Promise<InstalledBrowserExtension> {
  const store = getBrowserExtensionInstallStore()
  const { extensionId } = staged
  let previous: InstalledBrowserExtension | null
  let target: string
  try {
    // Why strict before touching disk: an unreadable installed.json must not clobber or orphan version folders.
    previous = store.getForWrite(extensionId)
    if (previous?.source === 'unpacked') {
      throw new Error(
        `${previous.name} is loaded unpacked; remove it before installing from the store`
      )
    }
    target = store.installDirectory(extensionId, staged.version)
  } catch (error) {
    await discardStagedWebStoreExtension(staged)
    throw error
  }
  const moved = previous?.path !== target
  if (!moved) {
    // Same version already in use: keep the loaded folder untouched.
    await discardStagedWebStoreExtension(staged)
  } else {
    try {
      forgetPreparedBrowserExtensionDirectory(target)
      await rm(target, { recursive: true, force: true })
      await rename(staged.directory, target)
    } catch (error) {
      await discardStagedWebStoreExtension(staged)
      throw error
    }
  }
  const { summary } = staged
  let record: InstalledBrowserExtension
  try {
    record = store.save({
      id: extensionId,
      name: summary.name,
      version: staged.version,
      path: target,
      source: 'webstore',
      iconPath: summary.iconPath,
      permissions: summary.permissions,
      hostPermissions: summary.hostPermissions,
      optionsPage: summary.optionsPage
    })
  } catch (error) {
    if (moved) {
      forgetPreparedBrowserExtensionDirectory(target)
      await rm(target, { recursive: true, force: true })
    }
    throw error
  }
  const replaced = previous && previous.path !== target ? previous : null
  try {
    if (replaced) {
      await reloadBrowserExtensionWhereEnabled(record)
    }
    if (enableInProfileId) {
      // An install from an SSH or This-device page turns it on in that page's local profile.
      const sourceProfileId = browserExtensionSourceProfileId(enableInProfileId)
      await startBrowserExtensionsForSettings(enableInProfileId)
      await loadBrowserExtensionIntoProfile(enableInProfileId, record)
      if (sourceProfileId !== enableInProfileId) {
        // Why start it: its attach settles an earlier removal, which would otherwise undo this enable.
        await startBrowserExtensionsForSettings(sourceProfileId)
        await loadBrowserExtensionIntoProfile(sourceProfileId, record)
      }
      browserSessionRegistry.updateEnabledExtensionIds((byProfile) =>
        withExtensionEnabled(byProfile, sourceProfileId, extensionId, true)
      )
      await loadBrowserExtensionWhereProfileRuns(sourceProfileId, record)
    }
  } catch (error) {
    if (replaced) {
      // Why everywhere: a page that loaded the new copy before the failure may not have it on.
      await unloadBrowserExtensionEverywhere(extensionId)
      store.save(replaced)
      await reloadBrowserExtensionWhereEnabled(replaced).catch(() => {})
      forgetPreparedBrowserExtensionDirectory(target)
      await rm(target, { recursive: true, force: true })
    } else if (!previous) {
      await unloadBrowserExtensionEverywhere(extensionId)
      await store.remove(extensionId)
    }
    throw error
  }
  if (replaced && isOwnedVersionFolder(extensionId, replaced.path)) {
    forgetPreparedBrowserExtensionDirectory(replaced.path)
    await rm(replaced.path, { recursive: true, force: true, maxRetries: 3 })
  }
  if (getHeldBrowserExtensionUpdate(extensionId)?.version === record.version) {
    forgetHeldBrowserExtensionUpdate(extensionId)
  }
  if (!previous) {
    recordBrowserExtensionInstalled('web_store')
  }
  if (options?.notifyListChanged !== false) {
    notifyBrowserExtensionListChanged()
  }
  return record
}
