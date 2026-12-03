import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isBunCompiledExecutable } from '../../shared/runtime/bun-compiled-executable'
import { resolveMainBundleDir } from './worker-thread-entry-path'

type EntryCandidates = [string, string?]

function appEntries(entryFileName: string, appPath: string, isPackaged: boolean): EntryCandidates {
  // Node mode bypasses asar integration; packaged entries must come from app.asar.unpacked.
  if (isPackaged && appPath.includes('app.asar')) {
    return [join(appPath.replace('app.asar', 'app.asar.unpacked'), 'out', 'main', entryFileName)]
  }
  return [join(appPath, entryFileName), join(appPath, 'out', 'main', entryFileName)]
}

function entriesWithoutApp(
  entryFileName: string,
  bundleDir: string,
  resourcesPath?: string
): EntryCandidates {
  // A cloned repo can plant out/main/<entry>.js; only use the trusted bundle and resources dirs.
  const sibling = join(bundleDir, entryFileName)
  return resourcesPath
    ? [join(resourcesPath, 'app.asar.unpacked', 'out', 'main', entryFileName), sibling]
    : [sibling]
}

function selectEntry(
  [entry, fallback]: EntryCandidates,
  pathExists: (candidate: string) => boolean
): string {
  return fallback && !pathExists(entry) ? fallback : entry
}

/** Plain-Node entries import this module; the build guard rejects literal Electron requires. */
export function resolveForkedChildEntryPath(
  entryFileName: string,
  appPath: string,
  isPackaged: boolean,
  pathExists: (candidate: string) => boolean = existsSync
): string {
  return selectEntry(appEntries(entryFileName, appPath, isPackaged), pathExists)
}

/** For ELECTRON_RUN_AS_NODE, which exposes resourcesPath but no app root. */
export function resolveForkedChildEntryPathWithoutApp(
  entryFileName: string,
  bundleDir: string,
  resourcesPath: string | undefined,
  pathExists: (candidate: string) => boolean = existsSync
): string {
  return selectEntry(entriesWithoutApp(entryFileName, bundleDir, resourcesPath), pathExists)
}

function inCurrentLayout<T>(
  entryFileName: string,
  withApp: (name: string, appPath: string, packaged: boolean) => T,
  withoutApp: (name: string, bundleDir: string, resourcesPath: string | undefined) => T
): T {
  if (hasAppEnvironment()) {
    const app = getAppEnvironment()
    return withApp(entryFileName, app.getAppPath(), app.isPackaged())
  }
  const baseDir = isBunCompiledExecutable()
    ? dirname(process.execPath)
    : resolveMainBundleDir(__dirname)
  return withoutApp(entryFileName, baseDir, process.resourcesPath)
}

export function getForkedChildEntryPath(entryFileName: string): string {
  return inCurrentLayout(
    entryFileName,
    resolveForkedChildEntryPath,
    resolveForkedChildEntryPathWithoutApp
  )
}

export async function findForkedChildEntryPath(entryFileName: string): Promise<string> {
  const [entry, fallback] = inCurrentLayout(entryFileName, appEntries, entriesWithoutApp)
  try {
    await access(entry)
    return entry
  } catch (error) {
    if (!fallback) {
      throw error
    }
    await access(fallback)
    return fallback
  }
}
