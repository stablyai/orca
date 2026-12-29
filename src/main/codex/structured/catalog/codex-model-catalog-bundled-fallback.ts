import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve as resolvePath, sep } from 'node:path'
import type { StructuredAgentResolutionOperation } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { CodexAccountReadKind } from './codex-models-cache-freshness'
import type { CodexModelCatalogListing } from './codex-structured-model-catalog'
import type { runCodexAppServerSession } from '../../app-server/codex-app-server-session'
import { assertStructuredAgentResolutionCurrent } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { readCodexTopLevelString } from '../../configuration/toml/config-toml-top-level-string'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'
import { fetchCodexModelCatalogListing } from './codex-structured-model-catalog'

type CodexAppServerSession = typeof runCodexAppServerSession

export const CODEX_BUNDLED_FALLBACK_AFTER_MS = 2_500
export const CODEX_BUNDLED_FALLBACK_TIMEOUT_MS = 8_000

const BUNDLED_FALLBACK_ENV_TO_DELETE = [
  'CODEX_ACCESS_TOKEN',
  'CODEX_API_KEY',
  'CODEX_AUTH',
  'OPENAI_API_KEY'
] as const

/** The Codex home whose config an isolated bundled catalog copies. */
export function bundledCatalogSourceHome(accountHomePath: string): string {
  return resolvePath(accountHomePath) === resolvePath(resolveOrcaManagedCodexHomePath())
    ? getSystemCodexHomePath()
    : accountHomePath
}

type CodexBundledCatalogHome = { path: string; dispose: () => Promise<void> }

function windowsHome(env: NodeJS.ProcessEnv | undefined): string {
  return process.platform === 'win32' ? homedir() : (env?.HOME ?? homedir())
}

/** A disposable empty Codex home keeps auth out, so the bundled catalog lists without network. */
async function createCodexBundledCatalogHome(
  sourceHome: string,
  env?: NodeJS.ProcessEnv
): Promise<CodexBundledCatalogHome> {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-catalog-'))
  const dispose = async (): Promise<void> => {
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(
      () => undefined
    )
  }
  try {
    const config = await readFile(join(sourceHome, 'config.toml'), 'utf8').catch(() => null)
    if (config !== null) {
      await writeFile(join(home, 'config.toml'), config)
      const catalog = readCodexTopLevelString(config, 'model_catalog_json')
      const expanded = catalog ? expandLeadingHomePath(catalog, windowsHome(env)) : null
      if (expanded && !isAbsolute(expanded)) {
        const destination = resolvePath(home, expanded)
        if (destination.startsWith(`${home}${sep}`)) {
          await mkdir(dirname(destination), { recursive: true })
          await copyFile(resolvePath(sourceHome, expanded), destination)
        }
      }
    }
    return { path: home, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

export type CodexModelCatalogSessionOutcome = {
  listing: CodexModelCatalogListing
  unavailable: AgentModelCatalogSuccess['unavailable']
  accountKnown: boolean
  accountRead: CodexAccountReadKind
}

export async function runCodexBundledModelCatalogFallback(input: {
  runSession: CodexAppServerSession
  command: string
  args: string[]
  env: Record<string, string>
  sourceHome: string
  cwd?: string
  listIn?: string | null
  operation?: StructuredAgentResolutionOperation
  signal: AbortSignal
}): Promise<CodexModelCatalogSessionOutcome> {
  const home = await createCodexBundledCatalogHome(input.sourceHome, input.env)
  const args = [...input.args]
  if (args.at(-1) === 'app-server') {
    args.splice(-1, 0, '-c', 'cli_auth_credentials_store=file')
  }
  try {
    return await input.runSession(
      {
        command: input.command,
        args,
        ...(input.listIn ? { cwd: input.listIn } : {}),
        cliPath: input.command,
        env: { ...input.env, CODEX_HOME: home.path },
        envToDelete: BUNDLED_FALLBACK_ENV_TO_DELETE,
        timeoutMs: CODEX_BUNDLED_FALLBACK_TIMEOUT_MS,
        signal: input.signal
      },
      async (rpc) => {
        assertStructuredAgentResolutionCurrent(input.operation)
        const listing = await fetchCodexModelCatalogListing({
          connection: rpc,
          cwd: input.cwd,
          operation: input.operation,
          timeoutMs: CODEX_BUNDLED_FALLBACK_TIMEOUT_MS
        })
        assertStructuredAgentResolutionCurrent(input.operation)
        return {
          listing,
          unavailable: undefined,
          accountKnown: false,
          accountRead: 'rpcError' as const
        }
      }
    )
  } finally {
    await home.dispose()
  }
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown }

function settle<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) {
    throw outcome.error
  }
  return outcome.value
}

/** Prefer the authenticated listing; after `afterMs` race it with a fast local fallback. */
export async function raceCodexModelCatalogProbeWithFallback<T>(input: {
  primary: Promise<T>
  stopPrimary: () => void
  runFallback: (signal: AbortSignal) => Promise<T>
  afterMs: number
  signal?: AbortSignal
}): Promise<T> {
  const primary = input.primary.then(
    (value): Outcome<T> => ({ ok: true, value }),
    (error): Outcome<T> => ({ ok: false, error })
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const delay = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), input.afterMs)
  })
  const early = await Promise.race([primary, delay])
  clearTimeout(timer)
  if (early !== null) {
    return settle(early)
  }
  const fallbackStop = new AbortController()
  const fallbackSignal = input.signal
    ? AbortSignal.any([input.signal, fallbackStop.signal])
    : fallbackStop.signal
  const fallback = Promise.resolve()
    .then(() => input.runFallback(fallbackSignal))
    .then(
      (value): { source: 'fallback'; outcome: Outcome<T> } => ({
        source: 'fallback',
        outcome: { ok: true, value }
      }),
      (error): { source: 'fallback'; outcome: Outcome<T> } => ({
        source: 'fallback',
        outcome: { ok: false, error }
      })
    )
  const winner = await Promise.race([
    primary.then((outcome) => ({ source: 'primary' as const, outcome })),
    fallback
  ])
  if (winner.source === 'primary') {
    fallbackStop.abort()
    return settle(winner.outcome)
  }
  if (winner.outcome.ok) {
    input.stopPrimary()
    return winner.outcome.value
  }
  return settle(await primary)
}
