import { realpath, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { parseWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import {
  decideOpenCodeDuplicate,
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../shared/agent-launch/picker/opencode-duplicate-picker'
import { parseOpenCodeCliVersion } from '../../shared/agent-launch/startup/opencode-cli-version'
import { extractExecutableToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import type { InstalledAgentDetectionOptions } from './installed-agent-detection'

export const WSL_PREFIX = '__ORCA_OPENCODE_DUP__'
export const WSL_SIBLING_WRAPPER_ERE =
  '(dirname([[:space:]]+--)?[[:space:]]+["\']?\\$0["\']?[[:space:]]*\\)?["\']?/|\\$\\{0%/\\*\\}["\']?/|\\./)opencode([[:space:]"\'`$;|&)]|$)'

// Multi-tool shim dispatchers share one binary across unrelated tools/versions, so path equality alone cannot prove sameness.
const MULTI_TOOL_SHIM_LAUNCHER = /(?:^|[/\\])(?:mise|volta-shim)(?:\.exe)?$/i

const RELATIVE_SIBLING_OPENCODE_RE =
  /(?:dirname(?:\s+--)?\s+["']?\$0["']?\s*\)?["']?\s*[/\\]|\$\{0%\/\*\}["']?[/\\]|%~dp0|\.[\\/])opencode(?:\.(?:exe|cmd|bat))?(?=["'\s`$;|&)]|$)/i

export function isMultiToolShimLauncher(filePath: string): boolean {
  return MULTI_TOOL_SHIM_LAUNCHER.test(filePath)
}

export type ParsedOverrideCommand =
  | { kind: 'executable'; command: string }
  | { kind: 'complex'; raw: string }

export function parseOverrideCommand(
  agent: 'opencode' | 'opencode2',
  overrides: InstalledAgentDetectionOptions['agentCmdOverrides'],
  platform: NodeJS.Platform
): ParsedOverrideCommand {
  const trimmed = overrides?.[agent]?.trim()
  if (!trimmed) {
    return { kind: 'executable', command: agent }
  }
  // PowerShell needs `& "C:\path with spaces\opencode.exe"`; the call operator is not the executable.
  const input = platform === 'win32' ? trimmed.replace(/^&\s+/, '') : trimmed
  const backslashEscapes = platform !== 'win32'
  let quote: string | null = null
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (quote) {
      if (char === quote) {
        quote = null
      } else if (char === '\\' && quote === '"' && backslashEscapes && index + 1 < input.length) {
        index += 1
      }
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (/\s/.test(char)) {
      // Multi-token overrides (e.g. `/usr/bin/env /opt/v1/opencode`) cannot be reduced to their launcher binary.
      return { kind: 'complex', raw: trimmed }
    } else if (char === '\\' && backslashEscapes && index + 1 < input.length) {
      index += 1
    }
  }
  const token = extractExecutableToken(input, { platform })
  return token && !/[\0\r\n]/.test(token)
    ? { kind: 'executable', command: token }
    : { kind: 'complex', raw: trimmed }
}

function normalizePathForComparison(filePath: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? filePath.toLowerCase() : filePath
}

async function canonicalTarget(program: string, platform: NodeJS.Platform): Promise<string> {
  const real = await realpath(program).catch(() => program)
  if (!/\.cmd$/i.test(real)) {
    return real
  }
  const text = await readFile(real, 'utf8').catch(() => '')
  const shim = parseWindowsCmdShim(text)
  if (!shim) {
    return real
  }
  const pathMod = platform === 'win32' ? path.win32 : path
  const resolved = pathMod.resolve(
    pathMod.dirname(real),
    shim.kind === 'node' ? shim.script : shim.target
  )
  return realpath(resolved).catch(() => resolved)
}

export async function sameResolvedFile(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const [a, b] = await Promise.all([
    canonicalTarget(left, platform),
    canonicalTarget(right, platform)
  ])
  if (isMultiToolShimLauncher(a) || isMultiToolShimLauncher(b)) {
    return false
  }
  return normalizePathForComparison(a, platform) === normalizePathForComparison(b, platform)
}

function wrapperDelegatesToTarget(
  text: string,
  opencodePath: string,
  opencodeRealPath: string,
  platform: NodeJS.Platform
): boolean {
  if (RELATIVE_SIBLING_OPENCODE_RE.test(text)) {
    return true
  }
  const haystack = platform === 'win32' ? text.toLowerCase() : text
  return [opencodePath, opencodeRealPath].some((candidate) => {
    const target = platform === 'win32' ? candidate.toLowerCase() : candidate
    return target.length > 0 && haystack.includes(target)
  })
}

export async function aliasSameInstall(
  opencodePath: string,
  opencode2Path: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const info = await stat(opencode2Path).catch(() => null)
  if (!info?.isFile() || info.size > 4096) {
    return false
  }
  const text = await readFile(opencode2Path, 'utf8').catch(() => '')
  if (!text || text.includes('\0')) {
    return false
  }
  const opencodeReal = await canonicalTarget(opencodePath, platform)
  if (!wrapperDelegatesToTarget(text, opencodePath, opencodeReal, platform)) {
    return false
  }
  const dir = path.dirname(opencode2Path)
  const siblingNames =
    platform === 'win32'
      ? ['opencode.exe', 'opencode.cmd', 'opencode.bat', 'opencode']
      : ['opencode']
  for (const name of siblingNames) {
    const sibling = path.join(dir, name)
    const siblingStat = await stat(sibling).catch(() => null)
    if (siblingStat?.isFile() && (await sameResolvedFile(opencodePath, sibling, platform))) {
      return true
    }
  }
  return false
}

/** Official OpenCode 2 writes an `opencode2` shim beside the real `opencode` binary. */
export async function openCodePathsShareInstall(
  opencodePath: string,
  opencode2Path: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (await sameResolvedFile(opencodePath, opencode2Path, platform)) {
    return true
  }
  return aliasSameInstall(opencodePath, opencode2Path, platform)
}

export function parseWslDuplicate(stdout: string): OpenCodeDuplicateInstall {
  const rows = new Map<
    string,
    { resolved: string; real: string; alias: boolean; version: string | null }
  >()
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith(WSL_PREFIX)) {
      continue
    }
    const [tag, resolved, real, alias, ...versionParts] = line.slice(WSL_PREFIX.length).split('\t')
    if (
      (tag !== 'opencode' && tag !== 'opencode2') ||
      !resolved ||
      !path.posix.isAbsolute(resolved)
    ) {
      continue
    }
    rows.set(tag, {
      resolved,
      real: real && path.posix.isAbsolute(real) ? real : resolved,
      alias: alias === '1',
      version: parseOpenCodeCliVersion(versionParts.join('\t'))
    })
  }
  const first = rows.get('opencode')
  const second = rows.get('opencode2')
  if (!first || !second) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const sameFile =
    first.real === second.real &&
    !isMultiToolShimLauncher(first.real) &&
    !isMultiToolShimLauncher(second.real)
  return decideOpenCodeDuplicate({
    bothFound: true,
    sameFile,
    aliasSameInstall: (first.alias || second.alias) && !isMultiToolShimLauncher(first.real),
    opencodeVersion: first.version,
    opencode2Version: second.version
  })
}
