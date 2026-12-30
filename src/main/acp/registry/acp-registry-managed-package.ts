// Isolated per-version npm/uv package installs for Official ACP Registry npx & uvx distributions.

import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'

const INSTALL_COMPLETE_MARKER = '.orca-install-complete.json'

const EXACT_VERSION = 'v?[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?'
const EXACT_NPX_PACKAGE_PATTERN = new RegExp(
  `^(?:@[^/@\\s]+/[^@\\s]+|[a-z0-9][a-z0-9._-]*)@${EXACT_VERSION}$`,
  'i'
)
const EXACT_UVX_PACKAGE_PATTERN = new RegExp(`^[a-z0-9][a-z0-9._-]*(?:@|==)${EXACT_VERSION}$`, 'i')
const SAFE_BIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i

const PACKAGE_INSTALL_TIMEOUT_MS = 10 * 60_000

export type PinnedPackageSpec = {
  name: string
  version: string
}

export function parsePinnedNpxPackageSpec(packageSpec: string): PinnedPackageSpec | null {
  const trimmed = packageSpec.trim()
  if (trimmed.length === 0 || trimmed.length > 256 || !EXACT_NPX_PACKAGE_PATTERN.test(trimmed)) {
    return null
  }
  const at = trimmed.lastIndexOf('@')
  return {
    name: trimmed.slice(0, at),
    version: trimmed.slice(at + 1).replace(/^v/i, '')
  }
}

export function parsePinnedUvxPackageSpec(packageSpec: string): PinnedPackageSpec | null {
  const trimmed = packageSpec.trim()
  if (trimmed.length === 0 || trimmed.length > 256 || !EXACT_UVX_PACKAGE_PATTERN.test(trimmed)) {
    return null
  }
  const eq = trimmed.lastIndexOf('==')
  const sep = eq !== -1 ? eq : trimmed.lastIndexOf('@')
  const sepLen = eq !== -1 ? 2 : 1
  return {
    name: trimmed.slice(0, sep),
    version: trimmed.slice(sep + sepLen).replace(/^v/i, '')
  }
}

export function resolveNpmPackageBinName(
  registryId: string,
  packageName: string,
  bin: string | Record<string, string> | undefined
): string | null {
  if (!bin) {
    return null
  }
  const baseName = packageName.split('/').pop() ?? packageName
  if (typeof bin === 'string') {
    return SAFE_BIN_NAME_PATTERN.test(baseName) ? baseName : null
  }
  const entries = Object.entries(bin)
    .filter(([name]) => SAFE_BIN_NAME_PATTERN.test(name))
    .sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) {
    return null
  }
  if (entries.length === 1) {
    return entries[0][0]
  }
  if (bin[baseName]) {
    return baseName
  }
  if (bin[registryId]) {
    return registryId
  }
  const uniqueTargets = new Set(entries.map(([, target]) => target))
  return uniqueTargets.size === 1 ? entries[0][0] : entries[0][0]
}

export function uvPackageCommandCandidates(registryId: string, packageName: string): string[] {
  const base = packageName.split('/').pop() ?? packageName
  return [
    ...new Set(
      [registryId, base, base.replace(/-acp$/i, '')].filter((name) =>
        SAFE_BIN_NAME_PATTERN.test(name)
      )
    )
  ]
}

function withoutNpmPrefix(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      continue
    }
    if (platform === 'win32' && key.toLowerCase() === 'npm_config_prefix') {
      continue
    }
    if (key === 'npm_config_prefix' || key === 'NPM_CONFIG_PREFIX') {
      continue
    }
    result[key] = value
  }
  return result
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function resolveBinExecutable(
  binDir: string,
  candidates: readonly string[],
  platform: NodeJS.Platform
): Promise<string | null> {
  const extensions = platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const name of candidates) {
    for (const ext of extensions) {
      const candidate = join(binDir, `${name}${ext}`)
      if (await fileExists(candidate)) {
        return candidate
      }
    }
  }
  return null
}

function commandFailureTail(stderr: string, stdout: string): string {
  const raw = (stderr || stdout).trim()
  return raw.length > 600 ? `…${raw.slice(-600)}` : raw
}

/** Installs a pinned Official ACP Registry npm or uv package into an isolated Orca-managed folder. */
export async function installManagedAcpRegistryPackage(input: {
  registryId: string
  version: string
  distribution: 'npx' | 'uvx'
  packageSpec: string
  root: string
  signal?: AbortSignal
  platform?: NodeJS.Platform
}): Promise<{ executable: string; binDir: string }> {
  const platform = input.platform ?? process.platform
  const parsed =
    input.distribution === 'npx'
      ? parsePinnedNpxPackageSpec(input.packageSpec)
      : parsePinnedUvxPackageSpec(input.packageSpec)
  if (!parsed) {
    throw new Error(`Registry package "${input.packageSpec}" must specify an exact pinned version.`)
  }

  const installRoot = join(
    input.root,
    input.version,
    input.distribution === 'npx' ? 'npm' : 'python'
  )
  const binDir =
    input.distribution === 'npx' && platform === 'win32' ? installRoot : join(installRoot, 'bin')
  await mkdir(installRoot, { recursive: true })

  if (input.distribution === 'npx') {
    const pkgRoot =
      platform === 'win32'
        ? join(installRoot, 'node_modules', ...parsed.name.split('/'))
        : join(installRoot, 'lib', 'node_modules', ...parsed.name.split('/'))
    const manifestPath = join(pkgRoot, 'package.json')
    const markerPath = join(installRoot, INSTALL_COMPLETE_MARKER)

    const readInstalled = async (requireMarker: boolean): Promise<string | null> => {
      if (requireMarker && !(await fileExists(markerPath))) {
        return null
      }
      if (!(await fileExists(manifestPath))) {
        return null
      }
      const raw = await readFile(manifestPath, 'utf8').catch(() => null)
      if (!raw) {
        return null
      }
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(raw)
      } catch {
        return null
      }
      if (!parsedJson || typeof parsedJson !== 'object') {
        return null
      }
      const name =
        'name' in parsedJson && typeof parsedJson.name === 'string' ? parsedJson.name : undefined
      const version =
        'version' in parsedJson && typeof parsedJson.version === 'string'
          ? parsedJson.version
          : undefined
      if (name !== parsed.name || version !== parsed.version) {
        return null
      }
      const rawBin = 'bin' in parsedJson ? parsedJson.bin : undefined
      let binField: string | Record<string, string> | undefined
      if (typeof rawBin === 'string') {
        binField = rawBin
      } else if (rawBin && typeof rawBin === 'object' && !Array.isArray(rawBin)) {
        const record: Record<string, string> = {}
        for (const [key, value] of Object.entries(rawBin)) {
          if (typeof value === 'string') {
            record[key] = value
          }
        }
        binField = record
      }
      const binName = resolveNpmPackageBinName(input.registryId, parsed.name, binField)
      return binName ? resolveBinExecutable(binDir, [binName], platform) : null
    }

    const already = await readInstalled(true)
    if (already) {
      return { executable: already, binDir }
    }

    const env = {
      ...withoutNpmPrefix(process.env, platform),
      npm_config_prefix: installRoot
    }
    const result = await runProcess(
      {
        program: platform === 'win32' ? 'npm.cmd' : 'npm',
        args: [
          'install',
          '--global',
          '--no-audit',
          '--no-fund',
          input.packageSpec,
          '--prefix',
          installRoot
        ],
        env,
        timeoutMs: PACKAGE_INSTALL_TIMEOUT_MS,
        signal: input.signal
      },
      'tail'
    )
    if (result.code !== 0) {
      throw new Error(
        `npm install failed for ${input.packageSpec}: ${commandFailureTail(result.stderr, result.stdout)}`
      )
    }
    const installed = await readInstalled(false)
    if (!installed) {
      throw new Error(`Installed ${input.packageSpec}, but could not locate its executable binary.`)
    }
    await writeFile(
      markerPath,
      JSON.stringify({ packageSpec: input.packageSpec, version: parsed.version }),
      'utf8'
    )
    return { executable: installed, binDir }
  }

  // uvx -> isolated uv tool install
  await mkdir(binDir, { recursive: true })
  const candidates = uvPackageCommandCandidates(input.registryId, parsed.name)
  const env: Record<string, string> = {
    ...withoutNpmPrefix(process.env, platform),
    UV_TOOL_DIR: installRoot,
    UV_TOOL_BIN_DIR: binDir
  }
  const result = await runProcess(
    {
      program: 'uv',
      args: ['tool', 'install', '--force', input.packageSpec],
      env,
      timeoutMs: PACKAGE_INSTALL_TIMEOUT_MS,
      signal: input.signal
    },
    'tail'
  )
  if (result.code !== 0) {
    throw new Error(
      `uv tool install failed for ${input.packageSpec}: ${commandFailureTail(result.stderr, result.stdout)}`
    )
  }
  const installed = await resolveBinExecutable(binDir, candidates, platform)
  if (!installed) {
    throw new Error(`Installed ${input.packageSpec}, but could not locate its executable binary.`)
  }
  return { executable: installed, binDir }
}
