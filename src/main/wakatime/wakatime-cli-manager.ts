import { access, chmod, copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { unzipSync } from 'fflate'
import { runProcess } from '@orca/process-host'
import {
  getWakaTimeInternalConfigPath,
  getWakaTimeResourcesDir,
  readIniSetting,
  writeIniSetting
} from './wakatime-config-file'

const GITHUB_RELEASES_API = 'https://api.github.com/repos/wakatime/wakatime-cli/releases/latest'
const GITHUB_DOWNLOAD_BASE = 'https://github.com/wakatime/wakatime-cli/releases/latest/download'
const VERSION_CHECK_INTERVAL_SECONDS = 4 * 60 * 60

export type WakaTimeCliStatus = {
  cliPath: string | null
  cliVersion: string | null
  isGlobal: boolean
}

function getPlatformSlug(): { osname: string; arch: string; ext: string } {
  const osname =
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : 'amd64'
  const ext = process.platform === 'win32' ? '.exe' : ''
  return { osname, arch, ext }
}

export function getLocalCliBinaryPath(): string {
  const { osname, arch, ext } = getPlatformSlug()
  return join(getWakaTimeResourcesDir(), `wakatime-cli-${osname}-${arch}${ext}`)
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
    await access(filePath, mode)
    return true
  } catch {
    return false
  }
}

async function findGlobalCliOnPath(): Promise<string | null> {
  const pathEnv = process.env.PATH ?? ''
  const binaryName = process.platform === 'win32' ? 'wakatime-cli.exe' : 'wakatime-cli'
  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim()
    if (!trimmed) {
      continue
    }
    const candidate = join(trimmed, binaryName)
    if (await isExecutableFile(candidate)) {
      return candidate
    }
  }
  return null
}

export async function getCliVersion(cliPath: string): Promise<string | null> {
  try {
    const result = await runProcess({
      program: cliPath,
      args: ['--version'],
      timeoutMs: 10_000
    })
    if (result.code === 0) {
      const version = result.stdout.trim() || result.stderr.trim()
      return version.length > 0 ? version : null
    }
  } catch {
    // Non-fatal: caller treats null version as missing/broken CLI.
  }
  return null
}

async function fetchLatestReleaseVersion(): Promise<string | null> {
  try {
    const response = await fetch(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'orca-wakatime'
      }
    })
    if (!response.ok) {
      return null
    }
    const data: unknown = await response.json()
    if (
      data &&
      typeof data === 'object' &&
      'tag_name' in data &&
      typeof data.tag_name === 'string'
    ) {
      return data.tag_name.trim()
    }
    return null
  } catch {
    return null
  }
}

async function isLocalCliUpToDate(currentVersion: string): Promise<boolean> {
  const internalCfg = getWakaTimeInternalConfigPath()
  const lastAccessedRaw = await readIniSetting(internalCfg, 'internal', 'cli_version_last_accessed')
  const nowSeconds = Math.floor(Date.now() / 1000)
  if (lastAccessedRaw) {
    const parsed = Number.parseInt(lastAccessedRaw, 10)
    if (Number.isFinite(parsed) && nowSeconds - parsed < VERSION_CHECK_INTERVAL_SECONDS) {
      return true
    }
  }

  const latestVersion = await fetchLatestReleaseVersion()
  await writeIniSetting(
    internalCfg,
    'internal',
    'cli_version_last_accessed',
    String(nowSeconds)
  ).catch(() => {})
  if (!latestVersion) {
    return true
  }
  await writeIniSetting(internalCfg, 'internal', 'cli_version', latestVersion).catch(() => {})
  return currentVersion === latestVersion || currentVersion.includes(latestVersion)
}

export async function downloadAndInstallCli(): Promise<WakaTimeCliStatus> {
  const { osname, arch, ext } = getPlatformSlug()
  const resourcesDir = getWakaTimeResourcesDir()
  const binaryName = `wakatime-cli-${osname}-${arch}${ext}`
  const targetPath = join(resourcesDir, binaryName)
  const backupPath = `${targetPath}.backup`
  const tempPath = `${targetPath}.tmp-${Date.now()}`
  const downloadUrl = `${GITHUB_DOWNLOAD_BASE}/wakatime-cli-${osname}-${arch}.zip`

  await mkdir(resourcesDir, { recursive: true })

  const response = await fetch(downloadUrl, {
    headers: { 'User-Agent': 'orca-wakatime' }
  })
  if (!response.ok) {
    throw new Error(`Failed to download wakatime-cli (${response.status} ${response.statusText})`)
  }
  const zipBytes = new Uint8Array(await response.arrayBuffer())
  const extracted = unzipSync(zipBytes)
  const matchingEntry = Object.entries(extracted).find(
    ([entryName]) => entryName === binaryName || entryName.endsWith(`/${binaryName}`)
  )
  if (!matchingEntry) {
    throw new Error(`wakatime-cli archive did not contain ${binaryName}`)
  }

  const hadExisting = await isExecutableFile(targetPath)
  if (hadExisting) {
    await copyFile(targetPath, backupPath).catch(() => {})
  }

  try {
    await writeFile(tempPath, matchingEntry[1])
    if (process.platform !== 'win32') {
      await chmod(tempPath, 0o755)
    }
    await rename(tempPath, targetPath)
    await rm(backupPath, { force: true }).catch(() => {})
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    if (hadExisting) {
      await rename(backupPath, targetPath).catch(() => {})
    }
    throw error
  }

  const cliVersion = await getCliVersion(targetPath)
  const internalCfg = getWakaTimeInternalConfigPath()
  const nowSeconds = Math.floor(Date.now() / 1000)
  await writeIniSetting(
    internalCfg,
    'internal',
    'cli_version_last_accessed',
    String(nowSeconds)
  ).catch(() => {})
  if (cliVersion) {
    await writeIniSetting(internalCfg, 'internal', 'cli_version', cliVersion).catch(() => {})
  }

  return { cliPath: targetPath, cliVersion, isGlobal: false }
}

export async function ensureWakaTimeCli(options?: {
  forceDownload?: boolean
  onStateChange?: (state: 'checking' | 'downloading') => void
}): Promise<WakaTimeCliStatus> {
  options?.onStateChange?.('checking')

  if (!options?.forceDownload) {
    const globalCli = await findGlobalCliOnPath()
    if (globalCli) {
      const cliVersion = await getCliVersion(globalCli)
      if (cliVersion) {
        return { cliPath: globalCli, cliVersion, isGlobal: true }
      }
    }

    const localCli = getLocalCliBinaryPath()
    if (await isExecutableFile(localCli)) {
      const cliVersion = await getCliVersion(localCli)
      if (cliVersion) {
        const upToDate = await isLocalCliUpToDate(cliVersion)
        if (upToDate) {
          return { cliPath: localCli, cliVersion, isGlobal: false }
        }
      }
    }
  }

  options?.onStateChange?.('downloading')
  return downloadAndInstallCli()
}
