import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { LaunchableInstalledBrowser } from './launchable-installed-browser'

const PLUTIL_TIMEOUT_MS = 3_000
const PLIST_READ_CONCURRENCY = 8

type BundleInfo = {
  CFBundleIdentifier?: unknown
  CFBundleDisplayName?: unknown
  CFBundleName?: unknown
  CFBundleURLTypes?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function applicationDirectories(): string[] {
  return [
    '/Applications',
    join(homedir(), 'Applications'),
    // Safari lives in the system cryptex on current macOS; /Applications only holds a link to it.
    '/System/Volumes/Preboot/Cryptexes/App/System/Applications'
  ]
}

async function listAppBundles(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries
      .filter(
        (entry) => entry.name.endsWith('.app') && (entry.isDirectory() || entry.isSymbolicLink())
      )
      .map((entry) => join(directory, entry.name))
  } catch {
    return []
  }
}

async function readBundleInfo(appPath: string): Promise<BundleInfo | null> {
  const result = await runProcess({
    program: '/usr/bin/plutil',
    args: ['-convert', 'json', '-o', '-', join(appPath, 'Contents', 'Info.plist')],
    timeoutMs: PLUTIL_TIMEOUT_MS
  })
  if (result.code !== 0) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function bundleHandlesWebLinks(info: BundleInfo): boolean {
  if (!Array.isArray(info.CFBundleURLTypes)) {
    return false
  }
  return info.CFBundleURLTypes.some((type: unknown) => {
    const schemes = isRecord(type) ? type.CFBundleURLSchemes : undefined
    return (
      Array.isArray(schemes) &&
      schemes.some((scheme) => typeof scheme === 'string' && /^https?$/i.test(scheme))
    )
  })
}

function runningBundlePath(): string | null {
  const index = process.execPath.indexOf('.app/')
  return index === -1 ? null : process.execPath.slice(0, index + '.app'.length)
}

export async function detectMacosInstalledBrowsers(): Promise<LaunchableInstalledBrowser[]> {
  const ownBundle = runningBundlePath()
  const bundles = (await Promise.all(applicationDirectories().map(listAppBundles)))
    .flat()
    .filter((appPath) => appPath !== ownBundle)
  const infos: (BundleInfo | null)[] = []
  for (let start = 0; start < bundles.length; start += PLIST_READ_CONCURRENCY) {
    const batch = bundles.slice(start, start + PLIST_READ_CONCURRENCY)
    infos.push(...(await Promise.all(batch.map(readBundleInfo))))
  }
  const seenBundleIds = new Set<string>()
  const browsers: LaunchableInstalledBrowser[] = []
  bundles.forEach((appPath, index) => {
    const info = infos[index]
    const bundleId = info?.CFBundleIdentifier
    if (!info || typeof bundleId !== 'string' || seenBundleIds.has(bundleId)) {
      return
    }
    if (!bundleHandlesWebLinks(info)) {
      return
    }
    seenBundleIds.add(bundleId)
    const displayName =
      typeof info.CFBundleDisplayName === 'string'
        ? info.CFBundleDisplayName
        : typeof info.CFBundleName === 'string'
          ? info.CFBundleName
          : basename(appPath, '.app')
    browsers.push({
      id: `macos:${bundleId}`,
      name: displayName,
      program: '/usr/bin/open',
      argsFor: (url) => ['-b', bundleId, url]
    })
  })
  return browsers
}
