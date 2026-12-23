import { realpath, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  decideOpenCodeDuplicate,
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../shared/agent-launch/picker/opencode-duplicate-picker'
import { parseOpenCodeCliVersion } from '../../shared/agent-launch/startup/opencode-cli-version'
import { extractExecutableToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { buildPosixFallbackPathPrelude } from '../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { buildPosixCommandPathLookupScript } from '../../shared/shell/command-resolution/posix-command-path-lookup'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { hydrateShellPathForAgentDetection } from '../ipc/command-path/agent-detection-shell-path'
import { buildLocalPreflightEnv } from '../ipc/preflight/preflight-local-env'
import { withWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import { probeOpenCodeCliVersion } from '../opencode/model-launch/opencode-cli-version'
import type { InstalledAgentDetectionOptions } from './installed-agent-detection'

const WSL_PREFIX = '__ORCA_OPENCODE_DUP__'

function commandFor(
  agent: 'opencode' | 'opencode2',
  overrides: InstalledAgentDetectionOptions['agentCmdOverrides'],
  platform: NodeJS.Platform
): string {
  const token = extractExecutableToken(overrides?.[agent], { platform })
  return token && !/[\0\r\n]/.test(token) ? token : agent
}

async function localProgram(command: string): Promise<string | null> {
  const env = withWindowsDiscoveryPath(await buildLocalPreflightEnv())
  const pathEnv = env?.PATH ?? env?.Path
  const resolved = await resolveCliCommandAsync(command, {
    ...(pathEnv ? { pathEnv } : {}),
    homePath: homedir()
  })
  return path.isAbsolute(resolved) ? resolved : null
}

async function sameResolvedFile(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    realpath(left).catch(() => left),
    realpath(right).catch(() => right)
  ])
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Official OpenCode 2 writes an `opencode2` shim beside the real `opencode` binary. */
export async function openCodePathsShareInstall(
  opencodePath: string,
  opencode2Path: string
): Promise<boolean> {
  if (await sameResolvedFile(opencodePath, opencode2Path)) {
    return true
  }
  return aliasSameInstall(opencodePath, opencode2Path)
}

async function aliasSameInstall(opencodePath: string, opencode2Path: string): Promise<boolean> {
  const info = await stat(opencode2Path).catch(() => null)
  if (!info?.isFile() || info.size > 4096) {
    return false
  }
  const text = await readFile(opencode2Path, 'utf8').catch(() => '')
  if (!text.includes('opencode') || text.includes('\0')) {
    return false
  }
  const sibling = path.join(path.dirname(opencode2Path), 'opencode')
  return sameResolvedFile(opencodePath, sibling)
}

async function localVersion(program: string): Promise<string | null> {
  const env = withWindowsDiscoveryPath(await buildLocalPreflightEnv())
  const capabilities = await probeOpenCodeCliVersion({
    executablePath: program,
    env: env ?? process.env
  })
  return capabilities.version
}

async function readLocalDuplicate(
  options?: InstalledAgentDetectionOptions
): Promise<OpenCodeDuplicateInstall> {
  const opencode = await localProgram(
    commandFor('opencode', options?.agentCmdOverrides, process.platform)
  )
  const opencode2 = await localProgram(
    commandFor('opencode2', options?.agentCmdOverrides, process.platform)
  )
  if (!opencode || !opencode2) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const [sameFile, alias, opencodeVersion, opencode2Version] = await Promise.all([
    sameResolvedFile(opencode, opencode2),
    aliasSameInstall(opencode, opencode2),
    localVersion(opencode),
    localVersion(opencode2)
  ])
  return decideOpenCodeDuplicate({
    bothFound: true,
    sameFile,
    aliasSameInstall: alias,
    opencodeVersion,
    opencode2Version
  })
}

async function readWslDuplicate(
  distro: string | undefined,
  options?: InstalledAgentDetectionOptions
): Promise<OpenCodeDuplicateInstall> {
  const opencode = commandFor('opencode', options?.agentCmdOverrides, 'linux')
  const opencode2 = commandFor('opencode2', options?.agentCmdOverrides, 'linux')
  const lookup = buildPosixCommandPathLookupScript(
    { kind: 'shell-variable', name: 'cmd' },
    { skipWindowsMountDirs: true }
  )
  const script = [
    buildPosixFallbackPathPrelude(),
    `cmd=${quotePosixShell(opencode)}`,
    lookup,
    'opencode_resolved=$resolved',
    `cmd=${quotePosixShell(opencode2)}`,
    lookup,
    'opencode2_resolved=$resolved',
    'if [ -n "$opencode_resolved" ] && [ -n "$opencode2_resolved" ]; then',
    'opencode_real=$(realpath "$opencode_resolved" 2>/dev/null || printf %s "$opencode_resolved")',
    'opencode2_real=$(realpath "$opencode2_resolved" 2>/dev/null || printf %s "$opencode2_resolved")',
    'alias=0',
    'if [ "$opencode_real" != "$opencode2_real" ] && [ -f "$opencode2_resolved" ]; then',
    'size=$(wc -c < "$opencode2_resolved" | tr -d " ")',
    'if [ "$size" -le 4096 ] && grep -q opencode "$opencode2_resolved" 2>/dev/null; then',
    'sibling=$(dirname "$opencode2_resolved")/opencode',
    'sibling_real=$(realpath "$sibling" 2>/dev/null || printf %s "$sibling")',
    'if [ "$sibling_real" = "$opencode_real" ]; then alias=1; fi',
    'fi',
    'fi',
    'opencode_ver=$("$opencode_resolved" --version 2>/dev/null | head -n 1 || true)',
    'opencode2_ver=$("$opencode2_resolved" --version 2>/dev/null | head -n 1 || true)',
    `printf '${WSL_PREFIX}%s\\t%s\\t%s\\t%s\\t%s\\n' ${quotePosixShell(opencode)} "$opencode_resolved" "$opencode_real" "$alias" "$opencode_ver"`,
    `printf '${WSL_PREFIX}%s\\t%s\\t%s\\t%s\\t%s\\n' ${quotePosixShell(opencode2)} "$opencode2_resolved" "$opencode2_real" "$alias" "$opencode2_ver"`,
    'fi'
  ].join('\n')
  try {
    const result = await runWslProcess({
      distro,
      loginPath: 'preferred',
      script,
      shell: 'sh',
      timeoutMs: 10_000
    })
    if (result.timedOut || result.code !== 0) {
      return OPENCODE_INSTALL_NOT_DUPLICATE
    }
    return parseWslDuplicate(result.stdout, opencode, opencode2)
  } catch {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
}

function parseWslDuplicate(
  stdout: string,
  opencode: string,
  opencode2: string
): OpenCodeDuplicateInstall {
  const rows = new Map<
    string,
    { resolved: string; real: string; alias: boolean; version: string | null }
  >()
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith(WSL_PREFIX)) {
      continue
    }
    const [command, resolved, real, alias, ...versionParts] = line
      .slice(WSL_PREFIX.length)
      .split('\t')
    if (!command || !resolved || !path.posix.isAbsolute(resolved)) {
      continue
    }
    rows.set(command, {
      resolved,
      real: real && path.posix.isAbsolute(real) ? real : resolved,
      alias: alias === '1',
      version: parseOpenCodeCliVersion(versionParts.join('\t'))
    })
  }
  const first = rows.get(opencode)
  const second = rows.get(opencode2)
  if (!first || !second) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  return decideOpenCodeDuplicate({
    bothFound: true,
    sameFile: first.real === second.real,
    aliasSameInstall: first.alias || second.alias,
    opencodeVersion: first.version,
    opencode2Version: second.version
  })
}

export async function readOpenCodeDuplicateInstall(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<OpenCodeDuplicateInstall> {
  await hydrateShellPathForAgentDetection(context)
  const wsl = getPreflightWslTarget(context)
  return wsl ? readWslDuplicate(wsl.distro, options) : readLocalDuplicate(options)
}
