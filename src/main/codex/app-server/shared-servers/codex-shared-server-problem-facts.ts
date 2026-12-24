import { isAbsolute, join } from 'node:path'
import { CODEX_PROBLEM_VERSION_PATTERN } from '../../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { resolveStoredAuthMode } from '../../../codex-accounts/credentials/codex-account-identity'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { AgentSessionJournalError } from '../../../native-chat/agent-session-journal/writing/journal-write-guards'
import { findInErrorChain } from '../../../provider-process/provider-error-chain'
import type { ProviderRelayStopReason } from '../../../provider-process/managed-provider-process'
import { providerExecutableMissing } from '../../../provider-process/provider-executable-missing'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import type { CodexAppServerLaunch } from '../codex-app-server-connection'
import type { CodexAppServerExit } from '../codex-app-server-connection-types'
import { CodexAppServerExitError } from '../codex-app-server-exit-error'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { codexServerExitCause } from '../codex-separate-server-telemetry'
import type {
  CodexServerMode,
  CodexSharedServerProblemFacts,
  CodexSharedServerProblemStage
} from '../codex-server-launch-telemetry'
import type { CodexSharedServer } from './codex-shared-server'

const MAX_AUTH_BYTES = 64 * 1024
const joinStages = [
  'spawn',
  'initialize',
  'exited_before_join',
  'announce',
  'fresh_start',
  'other_join'
] as const
type JoinStage = (typeof joinStages)[number]
const joinProblemFacts = Symbol('codexSharedJoinProblemFacts')
const joinExit = Symbol('codexSharedJoinExit')
type JoinError = Error & {
  stage?: JoinStage
  [joinProblemFacts]?: CodexSharedServerProblemFacts
  [joinExit]?: CodexAppServerExit
}

export function tagCodexSharedServerJoinError(
  error: unknown,
  stage: JoinStage,
  exit?: CodexAppServerExit
): JoinError {
  const tagged: JoinError =
    error instanceof Error ? error : new Error(String(error), { cause: error })
  if (exit) {
    tagged[joinExit] ??= exit
  }
  return joinStages.some((candidate) => tagged.stage === candidate)
    ? tagged
    : Object.assign(tagged, { stage })
}

export function codexSharedServerExitedBeforeJoin(): Error {
  return tagCodexSharedServerJoinError(
    new Error('codex shared app-server exited before the chat joined it'),
    'exited_before_join'
  )
}

export function withCodexSharedJoinProblemFacts(
  error: unknown,
  server: CodexSharedServer,
  pausedAtJoin: number
): JoinError {
  const tagged = tagCodexSharedServerJoinError(error, 'other_join')
  tagged[joinProblemFacts] ??= codexSharedServerProblemFacts(server, tagged.stage ?? 'other_join', {
    error: tagged,
    exit: tagged[joinExit],
    readerPaused: server.pausedMs() > pausedAtJoin
  })
  return tagged
}

export function codexSharedJoinProblemFacts(
  error: unknown,
  launch: CodexAppServerLaunch,
  codexVersion: string | undefined
): CodexSharedServerProblemFacts {
  const tagged: JoinError | undefined = error instanceof Error ? error : undefined
  const stage = joinStages.find((candidate) => candidate === tagged?.stage) ?? 'other_join'
  return (
    tagged?.[joinProblemFacts] ??
    codexSharedServerProblemFacts(null, stage, { error, launch, codexVersion })
  )
}

type ProblemContext = {
  error?: unknown
  exit?: CodexAppServerExit | undefined
  readerPaused?: boolean
  launch?: CodexAppServerLaunch
  codexVersion?: string | undefined
  mode?: CodexServerMode
  relayed?: boolean
  startedAt?: number
  reattached?: boolean
}

export function codexSharedServerProblemFacts(
  server: CodexSharedServer | null,
  stage: CodexSharedServerProblemStage,
  context: ProblemContext = {}
): CodexSharedServerProblemFacts {
  const launch = server?.spec.launch ?? context.launch
  const home = launch?.env?.CODEX_HOME
  const version = server?.spec.codexVersion ?? context.codexVersion
  const leases = server?.leases.size ?? 0
  const exit = context.exit
  const signal = exit?.signal
  const mode = context.mode ?? (server ? 'shared' : undefined)
  const kept =
    context.reattached ??
    server?.physicalConnection?.relay?.reattached ??
    Boolean(server?.relayed?.attach)
  const relayed = server
    ? server.physicalConnection
      ? Boolean(server.relay)
      : undefined
    : context.relayed
  const startedAt = server
    ? (server.keep.serverStartTimeMs ?? (kept ? undefined : server.startedAt))
    : kept
      ? undefined
      : context.startedAt
  const cause = codexServerExitCause(stage, exit)
  return {
    props: {
      stage,
      error_class: errorClass(stage, context),
      ...(exit?.relayStop && { relay_stop_reason: RELAY_STOP_REASON[exit.relayStop] }),
      ...(exit?.code !== undefined &&
        exit.code !== null && { exit_code: exitCodeBucket(exit.code) }),
      ...(exit && {
        exit_signal:
          signal === 'SIGKILL' ||
          signal === 'SIGTERM' ||
          signal === 'SIGSEGV' ||
          signal === 'SIGABRT' ||
          signal === 'SIGBUS'
            ? signal
            : signal
              ? 'other'
              : 'none'
      }),
      codex_version: version && CODEX_PROBLEM_VERSION_PATTERN.test(version) ? version : 'unknown',
      ...(relayed !== undefined && { relayed }),
      ...(mode && { mode }),
      ...(kept && { reattached: true }),
      ...(cause && { exit_cause: cause }),
      ...(startedAt !== undefined && { server_age: serverAge(Date.now() - startedAt) }),
      ...(leases > 0 && {
        chats_on_server: leases === 1 ? '1' : leases === 2 ? '2' : leases <= 5 ? '3_5' : '6_plus'
      }),
      ...(context.readerPaused !== undefined && { reader_paused: context.readerPaused }),
      fallback: 'none'
    },
    readAuthMode: () => readStoredAuthMode(home)
  }
}

type Props = CodexSharedServerProblemFacts['props']

const RELAY_STOP_REASON: Record<
  ProviderRelayStopReason,
  NonNullable<Props['relay_stop_reason']>
> = {
  'line-too-large': 'line_too_large',
  'line-unreadable': 'line_unreadable',
  'line-undeliverable': 'line_undeliverable',
  'spool-unreadable': 'spool_unreadable',
  'idle-stopped': 'idle_stopped',
  'cap-stopped': 'cap_stopped',
  closed: 'closed'
}

function exitCodeBucket(code: number): NonNullable<Props['exit_code']> {
  if (code === 0) {
    return '0'
  }
  if (code === 1) {
    return '1'
  }
  if (code === 2) {
    return '2'
  }
  if (code === 101) {
    return '101'
  }
  return code >= 128 ? '128_plus' : 'other'
}

function serverAge(ms: number): Props['server_age'] {
  if (ms < 15_000) {
    return 'lt_15s'
  }
  if (ms < 60_000) {
    return 'lt_1m'
  }
  if (ms < 600_000) {
    return 'lt_10m'
  }
  return ms < 3_600_000 ? 'lt_1h' : 'ge_1h'
}

function errorClass(
  stage: CodexSharedServerProblemStage,
  { error, exit }: ProblemContext
): Props['error_class'] {
  if (exit?.endedBy === 'stdin') {
    return 'stdin_closed'
  }
  if (exit?.endedBy === 'protocol') {
    return 'protocol'
  }
  if (exit?.ownerLost) {
    return 'owner_lost'
  }
  if (providerOutcomeLost(error)) {
    return 'relay_lost'
  }
  if (exit?.relayStop) {
    return 'relay_stopped'
  }
  if (exit?.signal) {
    return 'signal'
  }
  if (exit?.code !== undefined && exit.code !== null) {
    return 'exit_code'
  }
  if (providerExecutableMissing(error)) {
    return 'executable_missing'
  }
  return (
    findInErrorChain(error, (inner) => {
      if (inner instanceof CodexAppServerTimeoutError) {
        return 'timeout'
      }
      if (inner instanceof CodexAppServerExitError && inner.protocolFailure) {
        return 'protocol'
      }
      if (inner instanceof AgentSessionJournalError) {
        return 'journal'
      }
      return undefined
    }) ?? (stage === 'spawn' ? 'spawn_other' : 'other')
  )
}

async function readStoredAuthMode(
  home: string | undefined
): ReturnType<CodexSharedServerProblemFacts['readAuthMode']> {
  if (!home || !isAbsolute(home)) {
    return 'unknown'
  }
  try {
    const { handle, stats } = await openLocalRegularFile(join(home, 'auth.json'))
    try {
      if (stats.size > MAX_AUTH_BYTES) {
        return 'unknown'
      }
      const bytes = await readLocalFileBounded(handle, MAX_AUTH_BYTES, stats.size)
      const mode = resolveStoredAuthMode(JSON.parse(bytes.toString('utf8')))
      switch (mode) {
        case 'chatgpt':
        case 'chatgptAuthTokens':
          return 'chatgpt'
        case 'apikey':
        case 'bedrockApiKey':
        case 'bedrockAccessKeys':
          return 'api_key'
        case null:
          return 'unknown'
        default:
          return 'other'
      }
    } finally {
      await handle.close()
    }
  } catch {
    return 'unknown'
  }
}
