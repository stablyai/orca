// SSH DefaultShell may be cmd.exe, PowerShell or Git Bash; commands must parse identically across all three.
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
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE } from '../../orcad/diagnostics/orcad-host-unavailable'
import {
  ORCAD_WINDOWS_HOST_SCRIPT,
  ORCAD_WINDOWS_HOST_SCRIPT_FILENAME,
  ORCAD_WINDOWS_HOST_SCRIPT_PRESENT,
  type OrcadWindowsHostOp
} from '../host-state/orcad-windows-host-script'

const BARE_EXECUTABLE = /^[A-Za-z]:\/[A-Za-z0-9._+~/-]+$/u
// Leading digits are quoted: PowerShell would read `1e5` as a number and pass `100000`.
const BARE_ARGUMENT = /^[A-Za-z-][A-Za-z0-9._:+/=-]*$/u
// Match absolute drive paths and ordinary UNC shares without rewriting device prefixes or arbitrary strings.
const WINDOWS_PATH_ARGUMENT =
  /^(?:[A-Za-z]:[/\\]|(?:\\\\|\/\/)(?![?.](?:[/\\]|$))[^/\\]+[/\\][^/\\]+(?:[/\\]|$))/u
// cmd.exe expands %; PowerShell expands $, backticks and typographic quotes inside double quotes.
const UNQUOTABLE = /["%$`\r\n\u201C\u201D\u201E\u2018\u2019\u201A\u201B]/u

export class OrcadWindowsCommandLineError extends Error {
  readonly code = ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE
  constructor(value: string) {
    super(
      `Orca cannot pass ${JSON.stringify(value)} to node.exe on this Windows host: it contains ` +
        'a character cmd.exe or PowerShell would expand.'
    )
    this.name = 'OrcadWindowsCommandLineError'
  }
}

function hasUnsafeCharacter(value: string): boolean {
  return value.includes('\0') || UNQUOTABLE.test(value)
}

function normalizeWindowsArgument(value: string): string {
  return WINDOWS_PATH_ARGUMENT.test(value) ? normalizeWindowsRemotePath(value) : value
}

function quotedArgument(value: string): string {
  if (BARE_ARGUMENT.test(value)) {
    return value
  }
  // A trailing backslash would escape the closing quote for CommandLineToArgvW.
  if (value === '' || hasUnsafeCharacter(value) || value.endsWith('\\')) {
    throw new OrcadWindowsCommandLineError(value)
  }
  return `"${value}"`
}

function isStandaloneWindowsOrcadExecutable(program: string): boolean {
  const lower = program.toLowerCase()
  return lower === 'orcad.exe' || lower.endsWith('/orcad.exe')
}

export function orcadWindowsNodeCommandLine(executable: string, args: readonly string[]): string {
  const program = normalizeWindowsRemotePath(executable)
  const normalizedArgs = args.map(normalizeWindowsArgument)
  const standalone = isStandaloneWindowsOrcadExecutable(program)
  const argv = normalizedArgs.map(quotedArgument)
  if (!standalone && BARE_EXECUTABLE.test(program)) {
    return [program, ...argv].join(' ')
  }
  // The inner line is single-quoted PowerShell inside one double-quoted argument both shells keep.
  for (const value of [program, ...normalizedArgs]) {
    if (value === '' || hasUnsafeCharacter(value)) {
      throw new OrcadWindowsCommandLineError(value)
    }
  }
  // Compiled standalone Bun binaries honor BUN_BE_BUN/BUN_OPTIONS; scrub both across cmd.exe & PowerShell.
  const scrubPrefix = standalone
    ? ['Remove-Item', 'Env:BUN_BE_BUN,Env:BUN_OPTIONS', '-ErrorAction', 'SilentlyContinue;']
    : []
  const inner = [...scrubPrefix, '&', ...[program, ...normalizedArgs].map(powerShellLiteral)].join(
    ' '
  )
  return `powershell.exe -NoProfile -NonInteractive -Command "${inner}"`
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

export type WindowsPreparationStep =
  | 'windows_script_write'
  | 'windows_script_exec'
  | 'windows_script_marker'
  | 'windows_node_prepare'
  | 'windows_script_probe'

const prepSteps = new WeakMap<object, WindowsPreparationStep>()
export const tagWindowsPreparationError = <T>(e: T, step: WindowsPreparationStep): T => {
  if (typeof e === 'object' && e !== null && !prepSteps.has(e)) {
    prepSteps.set(e, step)
  }
  return e
}
export const readWindowsPreparationStep = (e: unknown): WindowsPreparationStep | null =>
  typeof e === 'object' && e !== null ? (prepSteps.get(e) ?? null) : null
const failAs = (step: WindowsPreparationStep) => (e: unknown) => {
  throw tagWindowsPreparationError(e, step)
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
  ): Promise<boolean> => {
    const command = orcadWindowsNodeCommandLine(orcadWindowsPinnedNodePath(target.host, baseDir), [
      script,
      op,
      ...args
    ])
    const answer = await execCommand(target.conn, command, {
      wrapCommand: false,
      signal: target.signal
    }).catch((error: unknown) => {
      if (
        op !== 'script-present' ||
        target.signal?.aborted ||
        (error instanceof Error && error.name === 'AbortError') ||
        isUnconfirmedSshCommandTermination(error)
      ) {
        throw error
      }
      return ''
    })
    return answer.trim().split(/\r?\n/u).at(-1) === ORCAD_WINDOWS_HOST_SCRIPT_PRESENT
  }
  if (!(await runOp(scriptPath, 'script-present', []).catch(failAs('windows_script_probe')))) {
    const partial = `${scriptPath}.${randomUUID()}.partial`
    await target.conn
      .writeFile(partial, ORCAD_WINDOWS_HOST_SCRIPT, {
        hostPlatform: target.host,
        signal: target.signal
      })
      .catch(failAs('windows_script_write'))
    if (
      !(await runOp(partial, 'script-install', [scriptPath]).catch(failAs('windows_script_exec')))
    ) {
      throw tagWindowsPreparationError(
        new Error(`Could not stage the orcad host script at ${scriptPath}.`),
        'windows_script_marker'
      )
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
