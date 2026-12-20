// SSH DefaultShell may be cmd.exe, PowerShell, or Git Bash; commands must parse identically in all three.
import { currentOrcadFence } from '../activation/orcad-activation-fence-scope'
import { ORCAD_WINDOWS_FENCE_ARG } from '../host-state/orcad-windows-host-fence-ops'
import {
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_WINDOWS_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  pinnedNodeRuntimeAsset,
  type NodeRuntimeTarget
} from '../../../shared/node-runtime/node-runtime-pin'
import { randomUUID } from 'node:crypto'
import type { OrcadHostTransport } from './orcad-host-transport'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import {
  joinRemotePath,
  normalizeWindowsRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { powerShellCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import { errorMessage } from '../../../shared/errors/error-message'
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE } from '../../orcad/diagnostics/orcad-host-unavailable'
import {
  ORCAD_WINDOWS_HOST_SCRIPT,
  ORCAD_WINDOWS_HOST_SCRIPT_FILENAME,
  ORCAD_WINDOWS_HOST_SCRIPT_PRESENT,
  type OrcadWindowsHostOp
} from '../host-state/orcad-windows-host-script'

const BARE_EXECUTABLE = /^[A-Za-z]:\/[A-Za-z0-9._+~/-]*$/u
// Leading digits are quoted: PowerShell would read `1e5` as a number and pass `100000`.
const BARE_ARGUMENT = /^[A-Za-z-][A-Za-z0-9._:+=/-]*$/u
// Backslashes, cmd %, PowerShell $/`/smart quotes, !, newlines, and NUL force encoded PowerShell fallback.
const FAST_QUOTE_UNSAFE = /["\\%$`!\r\n\0\u201C\u201D\u201E\u2018\u2019\u201A\u201B]/u

export class OrcadWindowsCommandLineError extends Error {
  readonly code = ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE
  constructor(value: string) {
    super(
      `Orca cannot pass ${JSON.stringify(value)} to node.exe on this Windows host: it contains ` +
        'a character cmd.exe, PowerShell, or Git Bash cannot safely receive.'
    )
    this.name = 'OrcadWindowsCommandLineError'
  }
}

export function normalizeWindowsDrivePath(value: string): string {
  return /^[A-Za-z]:[/\\]/u.test(value) ? normalizeWindowsRemotePath(value) : value
}

function tryFastArgument(value: string): string | null {
  if (BARE_ARGUMENT.test(value)) {
    return value
  }
  if (value !== '' && !FAST_QUOTE_UNSAFE.test(value)) {
    return `"${value}"`
  }
  return null
}

function isStandaloneWindowsOrcadExecutable(program: string): boolean {
  const normalized = normalizeWindowsRemotePath(program).toLowerCase()
  return normalized === 'orcad.exe' || normalized.endsWith('/orcad.exe')
}

/** Preserve empty strings, embedded quotes, and trailing backslashes under Windows PowerShell 5.1 native arg passing. */
function quotePowerShell51NativeArg(value: string): string {
  if (value === '') {
    return powerShellLiteral('""')
  }
  let escaped = value.replace(/(\\*)"/gu, '$1$1\\"')
  if (/\s/u.test(value)) {
    escaped = escaped.replace(/(\\+)$/u, '$1$1')
  }
  return powerShellLiteral(escaped)
}

export function orcadWindowsNodeCommandLine(executable: string, args: readonly string[]): string {
  for (const value of [executable, ...args]) {
    if (value.includes('\0')) {
      throw new OrcadWindowsCommandLineError(value)
    }
  }
  const program = normalizeWindowsDrivePath(executable)
  const standalone = isStandaloneWindowsOrcadExecutable(program)
  if (!standalone && BARE_EXECUTABLE.test(program)) {
    const fastArgs = args.map(tryFastArgument)
    if (fastArgs.every((arg): arg is string => arg !== null)) {
      return [program, ...fastArgs].join(' ')
    }
  }
  // Compiled standalone Bun binaries honor BUN_BE_BUN/BUN_OPTIONS; scrub both across cmd.exe & PowerShell.
  const scrubPrefix = standalone
    ? ['Remove-Item', 'Env:BUN_BE_BUN,Env:BUN_OPTIONS', '-ErrorAction', 'SilentlyContinue;']
    : []
  const inner = [
    ...scrubPrefix,
    '$LASTEXITCODE = $null;',
    '&',
    powerShellLiteral(program),
    ...args.map(quotePowerShell51NativeArg),
    ';',
    '$orcaOk = $?;',
    'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE };',
    'if (-not $orcaOk) { exit 1 }'
  ].join(' ')
  return powerShellCommand(inner)
}

export function orcadRemoteBaseDir(host: RemoteHostPlatform, remoteHome: string): string {
  return joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR)
}

export function orcadWindowsBaseDir(host: RemoteHostPlatform, slotDir: string): string {
  return remoteDirname(slotDir, host)
}

export function orcadWindowsPinnedNodePath(host: RemoteHostPlatform, baseDir: string): string {
  const target: NodeRuntimeTarget = host.arch === 'arm64' ? 'win32-arm64' : 'win32-x64'
  return joinRemotePath(
    host,
    baseDir,
    ORCAD_RUNTIMES_DIRNAME,
    `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${pinnedNodeRuntimeAsset(target).executableSha256}`,
    ORCAD_NODE_RUNTIME_WINDOWS_EXECUTABLE
  )
}

function orcadWindowsHostScriptPath(host: RemoteHostPlatform, baseDir: string): string {
  return joinRemotePath(host, baseDir, ORCAD_WINDOWS_HOST_SCRIPT_FILENAME)
}

export function orcadWindowsHostOpCommand(
  host: RemoteHostPlatform,
  baseDir: string,
  op: OrcadWindowsHostOp,
  args: readonly string[]
): string {
  const fence = currentOrcadFence()
  return orcadWindowsNodeCommandLine(orcadWindowsPinnedNodePath(host, baseDir), [
    orcadWindowsHostScriptPath(host, baseDir),
    ...(fence ? [ORCAD_WINDOWS_FENCE_ARG, fence.lockDir, fence.token] : []),
    op,
    ...args
  ])
}

export function orcadWindowsSlotOpCommand(
  host: RemoteHostPlatform,
  slotDir: string,
  op: OrcadWindowsHostOp,
  args: readonly string[]
): string {
  return orcadWindowsHostOpCommand(host, orcadWindowsBaseDir(host, slotDir), op, args)
}

export function orcadWindowsHomeOpCommand(
  host: RemoteHostPlatform,
  remoteHome: string,
  op: OrcadWindowsHostOp,
  args: readonly string[]
): string {
  return orcadWindowsHostOpCommand(host, orcadRemoteBaseDir(host, remoteHome), op, args)
}

const stagedHostScripts = new WeakMap<OrcadHostTransport, Set<string>>()

/** Content-addressed scripts publish atomically so concurrent readers never see truncated code. */
export async function installOrcadWindowsHostScript(
  target: { conn: OrcadHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
  baseDir: string
): Promise<void> {
  const scriptPath = orcadWindowsHostScriptPath(target.host, baseDir)
  const staged = stagedHostScripts.get(target.conn) ?? new Set<string>()
  stagedHostScripts.set(target.conn, staged)
  if (staged.has(scriptPath)) {
    return
  }
  // Run staged host-script ops rather than inline code.
  const runOp = async (
    script: string,
    op: OrcadWindowsHostOp,
    args: string[]
  ): Promise<{ ok: boolean; error?: unknown }> => {
    const command = orcadWindowsNodeCommandLine(orcadWindowsPinnedNodePath(target.host, baseDir), [
      script,
      op,
      ...args
    ])
    try {
      const answer = await execCommand(target.conn, command, {
        wrapCommand: false,
        signal: target.signal
      })
      return { ok: answer.trim().split(/\r?\n/u).at(-1) === ORCAD_WINDOWS_HOST_SCRIPT_PRESENT }
    } catch (error) {
      if (isUnconfirmedSshCommandTermination(error)) {
        throw error
      }
      return { ok: false, error }
    }
  }
  if (!(await runOp(scriptPath, 'script-present', [])).ok) {
    const partial = `${scriptPath}.${randomUUID()}.partial`
    await target.conn.writeFile(partial, ORCAD_WINDOWS_HOST_SCRIPT, {
      hostPlatform: target.host,
      signal: target.signal
    })
    const installed = await runOp(partial, 'script-install', [scriptPath])
    if (!installed.ok) {
      const detail = installed.error ? ` (${errorMessage(installed.error)})` : ''
      throw new Error(`Could not stage the orcad host script at ${scriptPath}${detail}.`)
    }
  }
  staged.add(scriptPath)
}

export function readOrcadWindowsEncodedAnswer(output: string, marker: string): string | null {
  const line = output
    .split(/\r?\n/u)
    .map((candidate) => candidate.trim())
    .findLast((candidate) => candidate === marker || candidate.startsWith(`${marker} `))
  if (line === undefined) {
    return null
  }
  const encoded = line.slice(marker.length).trim()
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) {
    return null
  }
  return Buffer.from(encoded, 'base64').toString('utf8')
}
