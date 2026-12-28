import { openSharedCodexChat } from '../../app-server/shared-servers/codex-shared-server-key'
import {
  codexUsesHostCredentials,
  readCodexConfiguredLaunchDefaults
} from '../launch/codex-configured-launch-defaults'
import { initializeCodexAppServerConnection } from '../../app-server/codex-app-server-handshake'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import type { NamedCheck } from '../launch/codex-structured-launch-account'
import { codexReplayAccountMatches } from '../launch/codex-structured-launch-account'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  isAgentSessionPreSpawnError,
  launchAccountFencedError,
  launchPreparationFailure
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { withLaunchModel } from '../launch/codex-structured-launch-resolution'
import type { StructuredLaunchRequest } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  DEFAULT_CODEX_REQUEST_TIMEOUT_MS,
  spawnCodexAppServerConnection,
  spawnRelayedCodexAppServerConnection
} from '../../app-server/codex-app-server-connection'
import { codexLaunchToolsKey } from '../../app-server/codex-app-server-relay'
import { trackSeparateCodexServer } from '../../app-server/codex-separate-server-telemetry'
import {
  reportCodexServerLaunch,
  reportCodexSharedServerProblem,
  type CodexServerFallbackReason
} from '../../app-server/codex-server-launch-telemetry'
import { sharedCodexServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'
import { codexSharedJoinProblemFacts } from '../../app-server/shared-servers/codex-shared-server-problem-facts'
import { CodexSharedServerUncontainedError } from '../../app-server/shared-servers/codex-shared-server-windows-job'
import { codexSkillRoots } from '../launch/codex-structured-skill-roots'
import { codexSystemHomeMissingCheck } from './codex-system-home-missing'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  providerRelayRouteInstalled,
  takeProviderRelayHandedBack
} from '../../../provider-relay/app-provider-relays'
import { providerRelayRunGate } from '../../../provider-relay/provider-relay-run-liveness'
import { refuseUnprovenUnroutedRun } from '../../../provider-relay/provider-relay-unrouted-gate'
import { traceRelayFallback } from '../../../provider-relay/provider-relay-route'
import { providerRelayPlacedRunOf } from '../../../provider-relay/provider-relay-placed-records'
import {
  codexPooledRunOf,
  sameCodexRun
} from '../../app-server/shared-servers/codex-shared-server-kept-runs'
import {
  providerRelayFrontPinned,
  refuseFrontOutsideRelay
} from '../../../provider-relay/provider-relay-front-pins'
import type {
  CodexStructuredLaunch as BaseLaunch,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

type CodexStructuredLaunch = BaseLaunch & NamedCheck
type CodexConnectionOpen = NonNullable<CodexStructuredSessionAdapterDeps['openConnection']>

const sharedOpeners = new WeakSet<CodexConnectionOpen>()

/** A shared server is many chats' process, so no one chat's recovery may ever signal it. */
export function opensSharedCodexServer(open: CodexConnectionOpen): boolean {
  return sharedOpeners.has(open)
}

/** Off or a custom Codex command: the chat spawns its own app-server, relayed where the daemon
 *  can keep it. On: it leases a thread on a shared one. */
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
    | 'homeContext'
    | 'launchAccount'
    | 'checkNamed'
  > & { model?: string },
  /** The chat's start: cancelled or superseded, or its Stop aborted the signal. */
  startup: {
    attempt?: { readonly cancelled: boolean }
    signal?: AbortSignal | undefined
    start?: StructuredLaunchRequest['start']
  } = {},
  platform: NodeJS.Platform = process.platform,
  pool: () => Pick<ReturnType<typeof sharedCodexServerPool>, 'open'> = sharedCodexServerPool
): CodexConnectionOpen {
  if (deps.openConnection) {
    const open = deps.openConnection
    return launch.checkNamed
      ? async (...args) => {
          await launch.checkNamed?.()
          return open(...args)
        }
      : open
  }
  // One whose tool grants or ephemeral thread end with this app starts its own too, but first
  // reattaches the chat's kept agent, so no second one ever runs beside it.
  if (launch.appBoundGrants) {
    traceRelayFallback('its tools are bound to this app')
  } else if (launch.ephemeral) {
    traceRelayFallback('its thread is ephemeral')
  }
  const appBound = launch.appBoundGrants === true || launch.ephemeral === true
  // Dedicated relays record that the kept thread may carry limits, even after the owner clears them.
  const limits = launch.homeContext?.model === launch.model ? launch.homeContext : undefined
  const wantsShared = !limits && deps.sharedServers?.() === true
  const launchOwn = spawnRelayedCodexAppServerConnection({
    chatKey: sessionId,
    ...(appBound ? { only: 'reattach' as const } : {}),
    toolsKey: () => codexLaunchToolsKey(launch.threadConfig, limits)
  })
  const own = (fallbackReason?: CodexServerFallbackReason): CodexConnectionOpen => {
    const mode = wantsShared ? 'fallback' : 'dedicated'
    const reason = wantsShared ? fallbackReason : undefined
    const open = trackSeparateCodexServer(launchOwn, launch.codexVersion, mode, reason)
    return async (connectionLaunch, handlers) => {
      if (launch.checkNamed) {
        connectionLaunch.beforeSpawn = launch.checkNamed
      }
      return open(connectionLaunch, handlers)
    }
  }
  // A run kept on a shared server is reattached there whatever the setting says now.
  const currentPooledRun = () => codexPooledRunOf(sessionId)
  const pooledRun = currentPooledRun()
  // A chat's own app-server runs under the terminal daemon where it can, so it survives a restart.
  // A chat whose tools were given the daemon's front (a bot's) never shares one: a shared server
  // has none, so its tools would end with this app.
  const ineligibleReason = (): CodexServerFallbackReason | undefined => {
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
    const placed = currentPooledRun()
    const ownNext = placed
      ? !pooled && (await providerRelayRunGate(sessionId, 'gone')) === 'gone'
      : await ownRunMayBeKept(sessionId)
    if (ownNext) {
      const current = currentPooledRun()
      if (current && !sameCodexRun(placed, current)) {
        throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
      }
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
    if (launch.checkNamed) {
      await launch.checkNamed()
      connectionLaunch.beforeSpawn = launch.checkNamed
    }
    refuseFrontOutsideRelay(sessionId)
    // A pooled launch retires a hand-back's exemption, as a relayed one does.
    takeProviderRelayHandedBack(sessionId)
    return openSharedCodexChat(pool(), connectionLaunch, handlers ?? {}, {
      sessionId,
      start: startup.start,
      skillRoots,
      codexVersion: launch.codexVersion ?? null,
      ...(freshStart ? { freshStart } : {}),
      ...(launch.launchAccount ? { launchAccount: launch.launchAccount } : {}),
      // A shared server runs no daemon tool front, and an ephemeral thread has no persisted
      // history to rebuild after a restart, so either ends with this app.
      keepable: !appBound
    })
      .then((connection) => {
        reportCodexServerLaunch('shared')
        return connection
      })
      .catch(async (error: unknown) => {
        // A chat nobody waits for any more gets no server of its own.
        const stopped = startup.attempt?.cancelled === true || startup.signal?.aborted === true
        if (error instanceof CodexSharedServerUncontainedError && !stopped) {
          // The chat's own server from here: recovery may signal it.
          sharedOpeners.delete(open)
          return trackSeparateCodexServer(
            spawnCodexAppServerConnection,
            launch.codexVersion,
            'fallback',
            'uncontained'
          )(connectionLaunch, handlers)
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

export async function prepareCodexConnectionLaunch(
  resolveLaunch: CodexStructuredSessionAdapterDeps['resolveLaunch'],
  acquireInput: StructuredAgentSessionAcquireInput,
  start: StructuredLaunchRequest['start']
): Promise<CodexStructuredLaunch> {
  const resolvedLaunch: CodexStructuredLaunch = await resolveLaunch({
    identity: acquireInput.identity,
    spawnToken: acquireInput.spawnToken,
    ...(acquireInput.accountFence ? { accountFence: acquireInput.accountFence } : {}),
    ...(acquireInput.targetAccount ? { targetAccount: acquireInput.targetAccount } : {}),
    start,
    ...(acquireInput.permissionMode ? { permissionMode: acquireInput.permissionMode } : {})
  }).catch((error: unknown) => {
    if (
      error instanceof KeptProviderRelayUnreachableError ||
      error instanceof KeptProviderRelayEndedError
    ) {
      throw error
    }
    throw launchPreparationFailure(error)
  })
  if (
    acquireInput.accountFence &&
    !(await codexReplayAccountMatches(acquireInput.accountFence, resolvedLaunch))
  ) {
    throw launchAccountFencedError()
  }
  if (acquireInput.targetAccount) {
    const { launchAccount, env, codexHome, envToDelete } = resolvedLaunch
    const childEnv = resolveProviderChildEnv(resolvedLaunch, process.env)
    if (
      !resolvedLaunch.checkNamed ||
      !acquireInput.targetAccount.current() ||
      start?.current() === false ||
      !codexHome ||
      codexHome !== env?.CODEX_HOME ||
      codexHome !== launchAccount?.codexHome ||
      envToDelete?.includes('CODEX_HOME') ||
      !(await codexUsesHostCredentials(codexHome, childEnv)) ||
      (acquireInput.targetAccount.accountId === null
        ? launchAccount.route !== 'system'
        : launchAccount.route !== 'managed' ||
          launchAccount.accountId !== acquireInput.targetAccount.accountId)
    ) {
      throw launchAccountFencedError()
    }
    await resolvedLaunch.checkNamed()
  }
  return withLaunchModel(resolvedLaunch, acquireInput.options)
}

// Acquisition publishes ownership before thread open, so named launches need the handshake now.
export async function initializeNamedCodexLaunch(
  connection: CodexAppServerConnection,
  cwd: string,
  mcpApps: boolean,
  { signal }: Pick<StructuredAgentSessionAcquireInput, 'signal'>
) {
  const wait = <T>(work: Promise<T>): Promise<T> => waitForPromiseWithSignal(work, signal)
  const init = await wait(
    initializeCodexAppServerConnection(connection, DEFAULT_CODEX_REQUEST_TIMEOUT_MS, { mcpApps })
  )
  const configured = await wait(readCodexConfiguredLaunchDefaults(connection, undefined, cwd))
  if (!configured?.hostCredentials) {
    throw new Error('Codex could not confirm the requested sign-in')
  }
  return { init, configured }
}
