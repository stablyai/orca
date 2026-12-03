import { runProcess } from '@orca/process-host'
import {
  resolveCommandOnLocalPath,
  type ResolveCommandOptions
} from '../ipc/command-path/command-path-resolver'
import {
  diagnoseJdtlsStartupFailure,
  type StartupFailureDiagnosisContext
} from './lsp-jdtls-startup-diagnosis'
import { lspSpawnEnv } from './lsp-jsonrpc-transport'

export type LanguageServerCommand = {
  /** Canonical server name from the registry (e.g. 'jdtls') for user-facing messages. */
  name?: string
  command: string
  args: string[]
  /** Flag that receives a per-workspace index directory owned by Orca, outside the repository. */
  workspaceDataFlag?: string
  /** Servers that import a build before answering need longer than the default request timeout. */
  requestTimeoutMs?: number
  initializationOptions?: Record<string, unknown>
  /** Optional server-specific hook to turn a startup exit into a user-actionable reason. */
  diagnoseStartupFailure?: (context: StartupFailureDiagnosisContext) => Promise<string | null>
}

type LanguageServerDiscoveryResult =
  | { ok: true; command: LanguageServerCommand }
  | { ok: false; reason: string }

type LanguageServerCandidate = LanguageServerCommand & {
  detectCommand?: string
  probeArgs?: string[]
  requiredHelpText?: string
  unavailableReason?: string
}

const COMMAND_DISCOVERY_TTL_MS = 30_000
const FAILED_COMMAND_DISCOVERY_TTL_MS = 1_000

const LANGUAGE_SERVER_CANDIDATES: Record<string, LanguageServerCandidate[]> = {
  kotlin: [{ command: 'kotlin-lsp', args: ['--stdio'], probeArgs: ['--version'] }],
  // jdtls --version starts the server; --help only prints the launcher usage.
  java: [
    {
      command: 'jdtls',
      // Read at startup, so it must be a JVM property rather than a workspace setting.
      args: ['--jvm-arg=-Djava.import.generatesMetadataFilesAtProjectRoot=false'],
      probeArgs: ['--help'],
      requiredHelpText: '-data',
      workspaceDataFlag: '-data',
      requestTimeoutMs: 60_000,
      diagnoseStartupFailure: diagnoseJdtlsStartupFailure,
      // Keep .project/.classpath/.settings in the -data index and skip builds into target/: navigation needs neither.
      initializationOptions: {
        settings: {
          java: {
            import: { generatesMetadataFilesAtProjectRoot: false },
            autobuild: { enabled: false }
          }
        }
      }
    }
  ],
  rust: [{ command: 'rust-analyzer', args: [], probeArgs: ['--version'] }],
  c: [{ command: 'clangd', args: [], probeArgs: ['--version'] }],
  cpp: [{ command: 'clangd', args: [], probeArgs: ['--version'] }],
  go: [{ command: 'gopls', args: [], probeArgs: ['version'] }],
  // pyright-langserver has no finite probe: every flag starts the server, which exits 1 without a transport.
  python: [{ command: 'pyright-langserver', args: ['--stdio'] }],
  typescript: [
    {
      command: 'tsgo',
      args: ['--lsp'],
      probeArgs: ['--help', '--all'],
      requiredHelpText: '--lsp',
      unavailableReason:
        'native TypeScript Go is installed, but this build does not expose LSP mode'
    }
  ],
  javascript: [
    {
      command: 'tsgo',
      args: ['--lsp'],
      probeArgs: ['--help', '--all'],
      requiredHelpText: '--lsp',
      unavailableReason:
        'native TypeScript Go is installed, but this build does not expose LSP mode'
    }
  ]
}

type CachedDiscovery =
  | { expiresAt: number; command: LanguageServerCommand }
  | { expiresAt: number; reason: string }

const discoveryCache = new Map<string, CachedDiscovery>()
const discoveryInFlight = new Map<string, Promise<LanguageServerDiscoveryResult>>()

const WINDOWS_RUNNABLE_EXTENSIONS = new Set(['.com', '.exe', '.bat', '.cmd'])
const DEFAULT_WINDOWS_PATHEXT = '.COM;.EXE;.BAT;.CMD'

function runnableWindowsEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  let rawPathExt: string | undefined
  const filtered: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'pathext') {
      rawPathExt = value
    } else {
      filtered[key] = value
    }
  }
  const source = rawPathExt?.trim() ? rawPathExt : DEFAULT_WINDOWS_PATHEXT
  const runnable = source
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => WINDOWS_RUNNABLE_EXTENSIONS.has(entry.toLowerCase()))
  // Only directly spawnable extensions work with spawnProcess (shell: false); e.g. skip .py/.vbs.
  filtered.PATHEXT = runnable.join(';')
  return filtered
}

export function findLanguageServerCommandPath(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string | null> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return resolveCommandOnLocalPath(command, options)
  }
  const env = runnableWindowsEnv(options.env ?? process.env)
  if (!env.PATHEXT) {
    return Promise.resolve(null)
  }
  // Empty cwd prevents Windows discovery from executing a same-named shim in an untrusted cwd.
  return resolveCommandOnLocalPath(command, { ...options, platform, env, cwd: '' })
}

async function candidatePassesProbe(
  candidate: LanguageServerCandidate,
  commandPath: string
): Promise<boolean> {
  if (!candidate.probeArgs) {
    return true
  }
  try {
    const result = await runProcess({
      program: commandPath,
      args: candidate.probeArgs,
      env: lspSpawnEnv(),
      timeoutMs: 3_000
    })
    if (result.timedOut || result.code !== 0) {
      return false
    }
    if (!candidate.requiredHelpText) {
      return true
    }
    return `${result.stdout}\n${result.stderr}`.includes(candidate.requiredHelpText)
  } catch {
    return false
  }
}

export function supportedLspLanguages(): string[] {
  return Object.keys(LANGUAGE_SERVER_CANDIDATES)
}

export function resetLanguageServerDiscoveryCache(): void {
  discoveryCache.clear()
  discoveryInFlight.clear()
}

async function discoverLanguageServerCommand(
  cacheKey: string,
  candidates: LanguageServerCandidate[]
): Promise<LanguageServerDiscoveryResult> {
  let installedButRejectedReason: string | null = null
  for (const candidate of candidates) {
    const detectCommand = candidate.detectCommand ?? candidate.command
    const detectedCommandPath = await findLanguageServerCommandPath(detectCommand)
    if (!detectedCommandPath) {
      continue
    }
    const commandPath =
      detectCommand === candidate.command
        ? detectedCommandPath
        : ((await findLanguageServerCommandPath(candidate.command)) ?? candidate.command)
    if (!(await candidatePassesProbe(candidate, commandPath))) {
      installedButRejectedReason =
        candidate.unavailableReason ??
        `${candidate.command} is installed but failed capability probing`
      continue
    }
    const command: LanguageServerCommand = {
      name: candidate.command,
      command: commandPath,
      args: candidate.args,
      workspaceDataFlag: candidate.workspaceDataFlag,
      requestTimeoutMs: candidate.requestTimeoutMs,
      initializationOptions: candidate.initializationOptions,
      diagnoseStartupFailure: candidate.diagnoseStartupFailure
    }
    discoveryCache.set(cacheKey, { expiresAt: Date.now() + COMMAND_DISCOVERY_TTL_MS, command })
    return { ok: true, command }
  }

  const reason =
    installedButRejectedReason ??
    `install one of: ${candidates.map((candidate) => candidate.command).join(', ')}`
  // Why: the renderer retries unavailable LSP activation after a short delay.
  // Keep failed probes below that cooldown so installs are picked up quickly.
  discoveryCache.set(cacheKey, { expiresAt: Date.now() + FAILED_COMMAND_DISCOVERY_TTL_MS, reason })
  return { ok: false, reason }
}

export async function resolveLanguageServerCommand(
  languageId: string
): Promise<LanguageServerDiscoveryResult> {
  const candidates = LANGUAGE_SERVER_CANDIDATES[languageId]
  if (!candidates) {
    return { ok: false, reason: `no built-in LSP server is configured for ${languageId}` }
  }

  const cacheKey =
    process.platform === 'win32'
      ? `${process.platform}:${process.env.PATH ?? ''}:${process.env.PATHEXT ?? ''}:${languageId}`
      : `${process.platform}:${process.env.PATH ?? ''}:${languageId}`
  const cached = discoveryCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    if ('command' in cached) {
      return { ok: true, command: cached.command }
    }
    return { ok: false, reason: cached.reason }
  }

  const inFlight = discoveryInFlight.get(cacheKey)
  if (inFlight) {
    return inFlight
  }

  // Why: opening several same-language files can race before the TTL cache is
  // populated. Share the probe so startup does not multiply `which`/`--version`
  // subprocesses by visible panes.
  const discovery = discoverLanguageServerCommand(cacheKey, candidates)
  discoveryInFlight.set(cacheKey, discovery)
  try {
    return await discovery
  } finally {
    if (discoveryInFlight.get(cacheKey) === discovery) {
      discoveryInFlight.delete(cacheKey)
    }
  }
}
