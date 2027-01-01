import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import {
  findEnvironmentByName,
  formatSavedEnvironmentSelector,
  type EnvironmentSummary
} from '../hosts/host-selector-alternatives'
import { LOCAL_ENVIRONMENT } from '../hosts/local-environment-selector'
import type { CliErrorContext } from '../output/cli-error-context'
import type { RuntimeClient } from '../runtime/client'
import { readActiveRuntimeRestart } from '../runtime/connection/runtime-restart-wait'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'

const PROBE_TIMEOUT_MS = 1_500
// Only minted handle shapes (UUID or 32-hex) may be probed across paired servers, never trailing text.
const LOOKUPABLE_TERMINAL_HANDLE_RE =
  /^(?:term_|structworker_)(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
type MatchedServer = NonNullable<CliErrorContext['terminalHandleServer']>

export function isLookupableTerminalHandle(value: string): boolean {
  return LOOKUPABLE_TERMINAL_HANDLE_RE.test(value)
}

export async function findTerminalHandleServer(args: {
  handle: string
  error: unknown
  remoteServerSelected: boolean
  targetedEnvironmentId?: string
  loadRuntimeClient: () => Promise<typeof RuntimeClient>
}): Promise<MatchedServer | undefined> {
  try {
    const userDataPath = getDefaultUserDataPath()
    const envs = (await listEnvironments(userDataPath)).map(({ id, name }) => ({ id, name }))
    const ambient = args.remoteServerSelected ? process.env.ORCA_ENVIRONMENT?.trim() : undefined
    const targetedId =
      args.targetedEnvironmentId ?? (ambient ? findEnvironmentByName(envs, ambient)?.id : undefined)
    const candidates: (EnvironmentSummary | null)[] = envs.filter((env) => env.id !== targetedId)
    // Skip local while a restart marker is active: sendLocalRuntimeRequest retries for up to 30 s.
    if (args.remoteServerSelected && !(await readActiveRuntimeRestart(userDataPath))) {
      candidates.push(null)
    }
    if (candidates.length === 0) {
      return undefined
    }
    const RuntimeClientClass = await args.loadRuntimeClient()
    const failedRuntimeId =
      args.error instanceof RuntimeRpcFailureError
        ? args.error.response._meta?.runtimeId
        : undefined
    const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    const matches: (EnvironmentSummary | null)[] = []
    await Promise.all(
      candidates.map(async (candidate) => {
        const client = new RuntimeClientClass(
          userDataPath,
          PROBE_TIMEOUT_MS,
          null,
          candidate?.id ?? null
        )
        const res = await client
          .call(
            'terminal.resolveIdentity',
            { terminal: args.handle },
            { timeoutMs: PROBE_TIMEOUT_MS, signal }
          )
          .catch(() => null)
        if (
          res?.result.identity.live === true &&
          (!failedRuntimeId || res._meta?.runtimeId !== failedRuntimeId)
        ) {
          matches.push(candidate)
        }
      })
    )
    if (matches.length !== 1) {
      return undefined
    }
    const matched = matches[0]
    if (matched === null) {
      return { selectorFlag: `--environment ${LOCAL_ENVIRONMENT}` }
    }
    return {
      name: matched.name || matched.id,
      selectorFlag:
        findEnvironmentByName(envs, matched.name)?.id !== matched.id
          ? `--environment ${quoteCliCommandArgument(matched.id)}`
          : formatSavedEnvironmentSelector(matched)
    }
  } catch {
    return undefined
  }
}
