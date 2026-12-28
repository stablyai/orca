import { staleHomeTurn } from './codex-home-context'
import { hasReachedAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { withCodexBotToolsAndSkills } from './codex-bot-tools-fit'
import { parseCodexInitializeVersion } from './codex-cli-freshness-probes'
import type {
  CodexSession,
  CodexStructuredLaunch
} from '../session-lifecycle/codex-structured-session-state'
import type { CodexHomeState } from './codex-bot-launch-options'

const CODEX_ASYNC_COMPACTION_MIN_VERSION = '0.163.0'
const CODEX_CONFIG_READ_BUDGET_MS = 2_000

const CODEX_BACKGROUND_COMPACTION_CONFIG: Readonly<Record<string, unknown>> = {
  'features.async_compaction': true,
  suppress_unstable_features_warning: true
}

// Start near the 90% auto-compact ceiling when no custom limit is set so Codex doesn't compact at 65%.
const CODEX_LATE_BACKGROUND_COMPACTION_CONFIG: Readonly<Record<string, unknown>> = {
  ...CODEX_BACKGROUND_COMPACTION_CONFIG,
  'features.async_compaction': { enabled: true, model_async_compact_threshold_percent: 85 }
}

/** Codex 0.163.0+ accepts `features.async_compaction` (boolean and threshold table); older builds warn. */
export function codexSupportsAsyncCompaction(version: string | null | undefined): boolean {
  return (
    typeof version === 'string' && hasReachedAppVersion(version, CODEX_ASYNC_COMPACTION_MIN_VERSION)
  )
}

/** True only when `config/read` succeeded and left `model_auto_compact_token_limit` unset. */
export function codexConfigHasDefaultAutoCompactLimit(configRead: unknown): boolean {
  if (typeof configRead !== 'object' || configRead === null || !('config' in configRead)) {
    return false
  }
  const { config } = configRead
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return false
  }
  return (
    !('model_auto_compact_token_limit' in config) || config.model_auto_compact_token_limit == null
  )
}

export function codexBackgroundCompactionThreadConfig(input: {
  enabled: boolean
  version: string | null | undefined
  configRead?: unknown
}): Readonly<Record<string, unknown>> | null {
  if (!input.enabled || !codexSupportsAsyncCompaction(input.version)) {
    return null
  }
  return codexConfigHasDefaultAutoCompactLimit(input.configRead)
    ? CODEX_LATE_BACKGROUND_COMPACTION_CONFIG
    : CODEX_BACKGROUND_COMPACTION_CONFIG
}

export async function withCodexBackgroundCompaction<
  T extends {
    cwd: string
    codexVersion?: string
    readOnly?: unknown
    backgroundCompaction?: boolean
    threadConfig?: Record<string, unknown>
  }
>(
  connection: Pick<CodexAppServerConnection, 'request'>,
  launch: T,
  options: {
    init: unknown
    configRead?: unknown
    configReadFailed?: boolean
    reattached?: boolean
    log: { logger?: StructuredAgentSessionLogger; sessionId: string }
  }
): Promise<T> {
  if (!launch.backgroundCompaction || launch.readOnly || options.reattached) {
    return launch
  }
  const version = parseCodexInitializeVersion(options.init) ?? launch.codexVersion
  if (!codexSupportsAsyncCompaction(version)) {
    return launch
  }
  let configRead = options.configRead
  if (configRead === undefined && !options.configReadFailed) {
    try {
      configRead = await connection.request(
        'config/read',
        { cwd: launch.cwd, includeLayers: false },
        { timeoutMs: CODEX_CONFIG_READ_BUDGET_MS }
      )
    } catch (error) {
      options.log.logger?.warn(
        'codex config/read failed while resolving background compaction threshold',
        {
          scope: 'codex-background-compaction',
          sessionId: options.log.sessionId,
          error
        }
      )
    }
  }
  const config = codexBackgroundCompactionThreadConfig({ enabled: true, version, configRead })
  if (!config) {
    return launch
  }
  return { ...launch, threadConfig: { ...launch.threadConfig, ...config } }
}

export async function prepareCodexThreadLaunch(
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>,
  opening: CodexStructuredLaunch,
  options: {
    init: unknown
    log: { logger?: StructuredAgentSessionLogger; sessionId: string }
  }
): Promise<{ launch: CodexStructuredLaunch; backgroundCompactionApplied?: boolean }> {
  const reattached = connection.relay?.reattached === true || connection.relay?.rebuilt === true
  const withSkills = await withCodexBotToolsAndSkills(connection, opening, options.log)
  const launch = await withCodexBackgroundCompaction(connection, withSkills.launch, {
    init: options.init,
    configRead: withSkills.configRead,
    configReadFailed: withSkills.configReadFailed,
    reattached,
    log: options.log
  })
  const version = parseCodexInitializeVersion(options.init) ?? launch.codexVersion
  const trackApplied = !reattached && !launch.readOnly && codexSupportsAsyncCompaction(version)
  return {
    launch,
    ...(trackApplied
      ? { backgroundCompactionApplied: Boolean(launch.threadConfig?.['features.async_compaction']) }
      : {})
  }
}

type LaunchState = CodexHomeState &
  Pick<CodexSession, 'ended' | 'backgroundCompactionApplied'> & {
    connection: Pick<CodexAppServerConnection, 'relay'>
  }

export async function codexSessionLaunchOutgrown(
  session: LaunchState | undefined,
  outdated: boolean,
  owes: () => Promise<boolean>,
  backgroundCompaction?: () => boolean
): Promise<'pending' | boolean | undefined> {
  if (!session || session.ended) {
    return undefined
  }
  const changed =
    session.codexHomeAttempt?.outcome === 'retry' ||
    staleHomeTurn(session, session.homeTransitionModel ?? session.homeLaunchModel)
  const settle = session.connection.relay?.settleReplayForOutgrown
  if (changed && settle) {
    if (await owes()) {
      return false
    }
    if (!(await settle())) {
      return 'pending'
    }
  }
  const relay = await session.connection.relay?.launchOutgrown?.(outdated || Boolean(changed), owes)
  if (relay !== undefined) {
    return relay
  }
  if (changed) {
    return !(await owes())
  }
  if (
    !session.readOnly &&
    session.backgroundCompactionApplied !== undefined &&
    backgroundCompaction !== undefined &&
    session.backgroundCompactionApplied !== backgroundCompaction()
  ) {
    return !(await owes())
  }
  return undefined
}
