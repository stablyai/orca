import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  spawnCodexAppServerConnection,
  spawnRelayedCodexAppServerConnection
} from '../../app-server/codex-app-server-connection'
import { scopeCodexSharedServerLaunch } from '../../app-server/shared-servers/codex-shared-server-key'
import { noteCodexSharedServerSkillRoots } from '../../app-server/shared-servers/codex-shared-server-lease-requests'
import { readCodexTopLevelString } from '../../configuration/toml/config-toml-top-level-string'
import { codexLaunchToolsKey } from '../../app-server/codex-app-server-relay'
import {
  reportCodexServerLaunch,
  reportCodexSharedServerProblem,
  type CodexServerFallbackReason
} from '../../app-server/codex-server-launch-telemetry'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { sharedCodexServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'
import { codexSharedJoinProblemFacts } from '../../app-server/shared-servers/codex-shared-server-problem-facts'
import { CodexSharedServerUncontainedError } from '../../app-server/shared-servers/codex-shared-server-windows-job'
import { codexSkillRoots } from '../launch/codex-structured-skill-roots'
import { codexSystemHomeMissingCheck } from './codex-system-home-missing'
import {
  providerRelayRouteInstalled,
  takeProviderRelayHandedBack
} from '../../../provider-relay/app-provider-relays'
import { providerRelayRunGate } from '../../../provider-relay/provider-relay-run-liveness'
import { refuseUnprovenUnroutedRun } from '../../../provider-relay/provider-relay-unrouted-gate'
import { traceRelayFallback } from '../../../provider-relay/provider-relay-route'
import { providerRelayPlacedRunOf } from '../../../provider-relay/provider-relay-placed-records'
import { codexPooledRunOf } from '../../app-server/shared-servers/codex-shared-server-kept-runs'
import {
  providerRelayFrontPinned,
  refuseFrontOutsideRelay
} from '../../../provider-relay/provider-relay-front-pins'
import type {
  CodexStructuredLaunch,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

type CodexConnectionOpen = NonNullable<CodexStructuredSessionAdapterDeps['openConnection']>

const sharedOpeners = new WeakSet<CodexConnectionOpen>()

/** A shared server is many chats' process, so no one chat's recovery may ever signal it. */
export function opensSharedCodexServer(open: CodexConnectionOpen): boolean {
  return sharedOpeners.has(open)
}

/** Off, a custom Codex command, or Windows: the chat spawns its own app-server, relayed where the
 *  daemon can keep it. On: it leases a thread on a shared one. Windows can't tell one chat's
 *  processes from another's under a shared server, so its Stop couldn't prove the chat's commands
 *  ended. */
export function codexConnectionOpener(
  deps: Pick<
    CodexStructuredSessionAdapterDeps,
    'openConnection' | 'sharedServers' | 'systemDefaultHomeSelected'
  >,
  sessionId: string,
  launch: Pick<
    CodexStructuredLaunch,
    | 'visuals'
    | 'linkedSkillsRoot'
    | 'codexVersion'
    | 'customCommand'
    | 'appBoundGrants'
    | 'ephemeral'
    | 'threadConfig'
  > &
    Partial<
      Pick<CodexStructuredLaunch, 'permissionPolicy' | 'readOnly' | 'cwd' | 'codexHome' | 'args'>
    >,
  /** The chat's start: cancelled or superseded, or its Stop aborted the signal. */
  startup: { attempt?: { readonly cancelled: boolean }; signal?: AbortSignal | undefined } = {},
  platform: NodeJS.Platform = process.platform,
  pool: () => Pick<ReturnType<typeof sharedCodexServerPool>, 'open'> = sharedCodexServerPool
): CodexConnectionOpen {
  if (deps.openConnection) {
    return deps.openConnection
  }
  // One whose tool grants or ephemeral thread end with this app starts its own too, but first
  // reattaches the chat's kept agent, so no second one ever runs beside it.
  if (launch.appBoundGrants) {
    traceRelayFallback('its tools are bound to this app')
  } else if (launch.ephemeral) {
    traceRelayFallback('its thread is ephemeral')
  }
  const appBound = launch.appBoundGrants === true || launch.ephemeral === true
  const wantsShared = deps.sharedServers?.() === true
  const launchOwn = spawnRelayedCodexAppServerConnection({
    chatKey: sessionId,
    ...(appBound ? { only: 'reattach' as const } : {}),
    toolsKey: () => codexLaunchToolsKey(launch.threadConfig)
  })
  const own =
    (fallbackReason?: CodexServerFallbackReason): CodexConnectionOpen =>
    async (connectionLaunch, handlers) => {
      const connection = await launchOwn(connectionLaunch, handlers)
      reportCodexServerLaunch(
        wantsShared ? 'fallback' : 'dedicated',
        wantsShared ? fallbackReason : undefined
      )
      return connection
    }
  // A run kept on a shared server is reattached there whatever the setting says now.
  const pooledRun = platform !== 'win32' && codexPooledRunOf(sessionId) !== null
  // A chat's own app-server runs under the terminal daemon where it can, so it survives a restart.
  // Windows never shares one (a shared server's Stop can't be attributed to one chat there), and
  // neither does a chat whose tools were given the daemon's front (a bot's): a shared server has
  // none, so its tools would end with this app.
  const ineligibleReason = (): CodexServerFallbackReason | undefined => {
    if (platform === 'win32') {
      return 'windows'
    }
    if (launch.customCommand) {
      return 'custom_command'
    }
    if (providerRelayFrontPinned(sessionId)) {
      return 'tool_front'
    }
    return undefined
  }
  const canShare = (): boolean => ineligibleReason() === undefined
  const initialIneligible = ineligibleReason()
  const pooled = wantsShared && initialIneligible === undefined
  if (!pooledRun && !pooled) {
    return own(initialIneligible)
  }
  const systemDefaultHomeSelected = deps.systemDefaultHomeSelected
  // Only a sharing chat's fresh server may refuse a missing ~/.codex, and only while this start and
  // System Default are still current.
  const freshStart =
    pooled && systemDefaultHomeSelected && startup.attempt
      ? codexSystemHomeMissingCheck({
          platform,
          codexVersion: launch.codexVersion,
          current: () =>
            startup.attempt?.cancelled !== true &&
            startup.signal?.aborted !== true &&
            deps.sharedServers?.() === true &&
            canShare() &&
            systemDefaultHomeSelected()
        })
      : undefined
  const skillRoots = codexSkillRoots({
    ...(launch.visuals ? { visualsSkillsRoot: launch.visuals.skill.skillsRoot } : {}),
    ...(launch.linkedSkillsRoot ? { linkedSkillsRoot: launch.linkedSkillsRoot } : {})
  })
  const open: CodexConnectionOpen = async (connectionLaunch, handlers) => {
    if (!providerRelayRouteInstalled()) {
      // No daemon to ask: the setting alone picks the path, and the last run's proof runs once in it.
      if (!pooled) {
        sharedOpeners.delete(open)
        return own(ineligibleReason() ?? initialIneligible)(connectionLaunch, handlers)
      }
      await refuseUnprovenUnroutedRun(sessionId)
      return viaPool(connectionLaunch, handlers)
    }
    // A chat's own agent kept from its last run is reattached as its own, never beside a pooled one;
    // a pooled run that ended lets a chat no longer pooled start its own.
    const ownNext = pooledRun
      ? !pooled && (await providerRelayRunGate(sessionId, 'gone')) === 'gone'
      : await ownRunMayBeKept(sessionId)
    if (ownNext) {
      sharedOpeners.delete(open)
      return own(pooledRun ? (ineligibleReason() ?? initialIneligible) : 'own_run_kept')(
        connectionLaunch,
        handlers
      )
    }
    return viaPool(connectionLaunch, handlers)
  }
  const viaPool: CodexConnectionOpen = async (connectionLaunch, handlers) => {
    // A pooled thread isn't kept by a daemon start, so its tools may not name one's front.
    refuseFrontOutsideRelay(sessionId)
    // A pooled launch retires a hand-back's exemption, as a relayed one does.
    takeProviderRelayHandedBack(sessionId)
    const { effectiveRoots, keyScope } = await resolvePooledSkillRoots(
      launch,
      connectionLaunch,
      skillRoots,
      sessionId
    )
    const pooledLaunch = keyScope
      ? scopeCodexSharedServerLaunch(connectionLaunch, keyScope)
      : connectionLaunch
    return pool()
      .open(pooledLaunch, handlers ?? {}, {
        sessionId,
        skillRoots: effectiveRoots,
        codexVersion: launch.codexVersion ?? null,
        ...(freshStart ? { freshStart } : {}),
        // A shared server runs no daemon tool front, and an ephemeral thread has no persisted
        // history to rebuild after a restart, so either ends with this app.
        keepable: !appBound
      })
      .then((connection) => {
        if (!keyScope) {
          noteCodexSharedServerSkillRoots(connection, effectiveRoots)
        }
        reportCodexServerLaunch('shared')
        return connection
      })
      .catch(async (error: unknown) => {
        // A chat nobody waits for any more gets no server of its own.
        const stopped = startup.attempt?.cancelled === true || startup.signal?.aborted === true
        if (error instanceof CodexSharedServerUncontainedError && !stopped) {
          // The chat's own server from here: recovery may signal it.
          sharedOpeners.delete(open)
          const connection = await spawnCodexAppServerConnection(connectionLaunch, handlers)
          reportCodexServerLaunch('fallback', 'uncontained')
          return connection
        }
        if (!stopped) {
          reportCodexSharedServerProblem(
            isAgentSessionPreSpawnError(error) && error.reason === 'codexSystemHomeMissing'
              ? 'system_home_refused'
              : 'join_failed',
            codexSharedJoinProblemFacts(error, connectionLaunch, launch.codexVersion ?? undefined)
          )
        }
        throw error
      })
  }
  sharedOpeners.add(open)
  return open
}

/** The chat's last run was its own relayed agent, and only a gone verdict lets a pool replace it. */
async function ownRunMayBeKept(sessionId: string): Promise<boolean> {
  const run = providerRelayPlacedRunOf(sessionId)
  return run !== null && (await providerRelayRunGate(sessionId, 'gone')) !== 'gone'
}

const NON_STRING_TOML_VALUE =
  /^(?:true|false|[+-]?(?:inf|nan|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)|0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|\[.*|\{.*)$/i

function parseCliDefaultPermissionsValue(raw: string): string | null {
  const quoted = readCodexTopLevelString(raw, 'default_permissions')
  if (quoted !== null) {
    return quoted
  }
  const value = /^\s*default_permissions\s*=\s*(.+)$/.exec(raw)?.[1]?.trim()
  if (
    !value ||
    value.startsWith('"') ||
    value.startsWith("'") ||
    value.startsWith('#') ||
    NON_STRING_TOML_VALUE.test(value)
  ) {
    return null
  }
  return value
}

function cliDefaultPermissionsOverride(args: readonly string[] | undefined): string | null {
  let matched: string | null = null
  const list = args ?? []
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i] ?? ''
    const raw =
      arg === '-c' || arg === '--config'
        ? (list[i + 1] ?? '')
        : (/^(?:--config=|-c=?)(.+)$/.exec(arg)?.[1] ?? '')
    const parsed = raw ? parseCliDefaultPermissionsValue(raw) : null
    if (parsed !== null) {
      matched = parsed
    }
  }
  return matched
}

async function resolvePooledSkillRoots(
  launch: Pick<CodexStructuredLaunch, 'visuals' | 'linkedSkillsRoot'> &
    Partial<
      Pick<CodexStructuredLaunch, 'permissionPolicy' | 'readOnly' | 'cwd' | 'codexHome' | 'args'>
    >,
  connectionLaunch: Parameters<CodexConnectionOpen>[0],
  defaultRoots: readonly string[],
  sessionId: string
): Promise<{ effectiveRoots: readonly string[]; keyScope?: string }> {
  const sandbox = launch.permissionPolicy?.sandbox
  if (!launch.visuals || launch.readOnly || !sandbox || sandbox === 'danger-full-access') {
    return { effectiveRoots: defaultRoots }
  }
  let profile = cliDefaultPermissionsOverride(connectionLaunch.args ?? launch.args)
  if (profile === null) {
    const codexHome =
      connectionLaunch.env?.CODEX_HOME || launch.codexHome || path.join(homedir(), '.codex')
    const candidates: string[] = [path.join(codexHome, 'config.toml')]
    const cwd = connectionLaunch.cwd || launch.cwd
    if (cwd) {
      const dirs: string[] = []
      for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
        dirs.push(dir)
        if (path.dirname(dir) === dir) {
          break
        }
      }
      for (const dir of dirs.toReversed()) {
        candidates.push(path.join(dir, '.codex', 'config.toml'))
      }
    }
    const texts = await Promise.all(
      candidates.map((file) => readFile(file, 'utf8').catch(() => null))
    )
    for (const text of texts) {
      const found = text ? readCodexTopLevelString(text, 'default_permissions') : null
      if (found !== null) {
        profile = found
      }
    }
  }
  if (!profile || profile.trim().length === 0 || profile.startsWith(':')) {
    return { effectiveRoots: defaultRoots }
  }
  if (sandbox === 'read-only') {
    return {
      effectiveRoots: launch.linkedSkillsRoot
        ? codexSkillRoots({ linkedSkillsRoot: launch.linkedSkillsRoot })
        : []
    }
  }
  return { effectiveRoots: defaultRoots, keyScope: sessionId }
}
