import { lstat, readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'
import {
  parseRawManagedPolicy,
  type OrcaManagedPolicyLoadState
} from '../../../shared/orca-profiles/orca-managed-policy'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  getMacOsManagedPreferencesPaths,
  hasWindowsSubkey,
  LINUX_MANAGED_POLICY_PATH,
  parseWindowsRegQueryOutput,
  WINDOWS_MANAGED_POLICY_REG_KEY
} from './managed-policy-paths'

const OS_TOOL_TIMEOUT_MS = 4_000

function isPackagedBuild(): boolean {
  return hasAppEnvironment() && getAppEnvironment().isPackaged()
}

async function readDevOverrideManagedPolicy(
  env: NodeJS.ProcessEnv,
  packaged: boolean
): Promise<OrcaManagedPolicyLoadState | null> {
  if (packaged || env.NODE_ENV === 'production') {
    return null
  }
  const inline = env.ORCA_MANAGED_POLICY_JSON?.trim()
  if (inline) {
    try {
      return parseRawManagedPolicy(JSON.parse(inline), 'dev-override')
    } catch {
      return {
        status: 'invalid',
        source: 'dev-override',
        error: 'ORCA_MANAGED_POLICY_JSON is not valid JSON.'
      }
    }
  }
  const filePath = env.ORCA_MANAGED_POLICY_FILE?.trim()
  if (filePath) {
    try {
      const contents = await readFile(filePath, 'utf-8')
      return parseRawManagedPolicy(JSON.parse(contents), 'dev-override')
    } catch (error) {
      return {
        status: 'invalid',
        source: 'dev-override',
        error: `Could not read ORCA_MANAGED_POLICY_FILE: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
  return null
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

async function readMacOsManagedPolicy(
  paths: readonly string[] = getMacOsManagedPreferencesPaths(safeUsername())
): Promise<OrcaManagedPolicyLoadState> {
  for (const plistPath of paths) {
    let stats
    try {
      stats = await lstat(plistPath)
    } catch (error) {
      if (isMissingFileError(error)) {
        continue
      }
      return {
        status: 'invalid',
        source: 'macos-mdm',
        error: 'Managed preferences file could not be inspected.'
      }
    }
    if (
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.uid !== 0 ||
      (stats.mode & 0o022) !== 0
    ) {
      return {
        status: 'invalid',
        source: 'macos-mdm',
        error: 'Managed preferences file must be a root-owned, non-writable regular file.'
      }
    }
    try {
      const result = await runProcess({
        program: '/usr/bin/plutil',
        args: ['-convert', 'json', '-o', '-', plistPath],
        timeoutMs: OS_TOOL_TIMEOUT_MS
      })
      if (result.code !== 0 || result.timedOut) {
        return {
          status: 'invalid',
          source: 'macos-mdm',
          error: 'Could not parse macOS Managed Preferences plist.'
        }
      }
      return parseRawManagedPolicy(JSON.parse(result.stdout), 'macos-mdm')
    } catch {
      return {
        status: 'invalid',
        source: 'macos-mdm',
        error: 'Could not read macOS Managed Preferences plist.'
      }
    }
  }
  return { status: 'none' }
}

function trustedWindowsRegExePath(): string {
  const sysRoot = process.env.SystemRoot?.trim()
  if (sysRoot && /^[A-Za-z]:\\Windows$/i.test(sysRoot)) {
    return `${sysRoot}\\System32\\reg.exe`
  }
  return 'C:\\Windows\\System32\\reg.exe'
}

export type WindowsRegQueryResult = {
  code: number | null
  stdout: string
  timedOut: boolean
}

export async function readWindowsManagedPolicy(
  regKey: string = WINDOWS_MANAGED_POLICY_REG_KEY,
  queryKey: (key: string) => Promise<WindowsRegQueryResult> = async (key) => {
    const result = await runProcess({
      program: trustedWindowsRegExePath(),
      args: ['query', key],
      timeoutMs: OS_TOOL_TIMEOUT_MS
    })
    return { code: result.code, stdout: result.stdout, timedOut: result.timedOut }
  }
): Promise<OrcaManagedPolicyLoadState> {
  try {
    const result = await queryKey(regKey)
    if (result.timedOut) {
      return {
        status: 'invalid',
        source: 'windows-registry',
        error: 'Timed out reading Windows managed policy registry key.'
      }
    }
    if (result.code !== 0) {
      // Locale-independent absence check: verify HKLM\SOFTWARE\Policies is readable and neither
      // StablyAI nor StablyAI\Orca exists as a subkey (restricted ACL on an existing key fails closed).
      const policiesRoot = await queryKey('HKLM\\SOFTWARE\\Policies')
      if (policiesRoot.code !== 0 || policiesRoot.timedOut) {
        return {
          status: 'invalid',
          source: 'windows-registry',
          error: 'Could not read Windows managed policy registry key.'
        }
      }
      if (!hasWindowsSubkey(policiesRoot.stdout, 'StablyAI')) {
        return { status: 'none' }
      }
      const vendorKey = await queryKey('HKLM\\SOFTWARE\\Policies\\StablyAI')
      if (vendorKey.code !== 0 || vendorKey.timedOut) {
        return {
          status: 'invalid',
          source: 'windows-registry',
          error: 'Windows StablyAI managed policy key exists but could not be read.'
        }
      }
      if (!hasWindowsSubkey(vendorKey.stdout, 'Orca')) {
        return { status: 'none' }
      }
      return {
        status: 'invalid',
        source: 'windows-registry',
        error: 'Windows Orca managed policy key exists but could not be read.'
      }
    }
    const parsed = parseWindowsRegQueryOutput(result.stdout)
    if (Object.keys(parsed).length === 0) {
      return {
        status: 'invalid',
        source: 'windows-registry',
        error: 'Windows Orca managed policy key is present but contains no policy values.'
      }
    }
    return parseRawManagedPolicy(parsed, 'windows-registry')
  } catch {
    return {
      status: 'invalid',
      source: 'windows-registry',
      error: 'Failed to invoke reg.exe while reading Windows managed policy.'
    }
  }
}

export async function readLinuxManagedPolicyFromPath(
  policyPath: string = LINUX_MANAGED_POLICY_PATH,
  options: { requireRootOwner?: boolean } = {}
): Promise<OrcaManagedPolicyLoadState> {
  const requireRootOwner = options.requireRootOwner ?? true
  let stats
  try {
    stats = await lstat(policyPath)
  } catch (error) {
    if (isMissingFileError(error)) {
      return { status: 'none' }
    }
    return {
      status: 'invalid',
      source: 'linux-etc',
      error: 'Managed policy file could not be inspected.'
    }
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    return {
      status: 'invalid',
      source: 'linux-etc',
      error: 'Managed policy path must be a regular file, not a symlink.'
    }
  }
  if (requireRootOwner && stats.uid !== 0) {
    return {
      status: 'invalid',
      source: 'linux-etc',
      error: 'Managed policy file must be owned by root.'
    }
  }
  if ((stats.mode & 0o022) !== 0) {
    return {
      status: 'invalid',
      source: 'linux-etc',
      error: 'Managed policy file must not be group- or world-writable.'
    }
  }
  try {
    const contents = await readFile(policyPath, 'utf-8')
    return parseRawManagedPolicy(JSON.parse(contents), 'linux-etc')
  } catch {
    return {
      status: 'invalid',
      source: 'linux-etc',
      error: 'Managed policy file is not valid JSON.'
    }
  }
}

function safeUsername(): string | undefined {
  try {
    return userInfo().username
  } catch {
    return undefined
  }
}

export async function loadManagedPolicy(options?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  packaged?: boolean
}): Promise<OrcaManagedPolicyLoadState> {
  const env = options?.env ?? process.env
  const packaged = options?.packaged ?? isPackagedBuild()
  const devOverride = await readDevOverrideManagedPolicy(env, packaged)
  if (devOverride) {
    return devOverride
  }
  const platform = options?.platform ?? process.platform
  if (platform === 'darwin') {
    return readMacOsManagedPolicy()
  }
  if (platform === 'win32') {
    return readWindowsManagedPolicy()
  }
  if (platform === 'linux') {
    return readLinuxManagedPolicyFromPath()
  }
  return { status: 'none' }
}
