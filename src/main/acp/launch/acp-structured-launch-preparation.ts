// Startup never installs a managed runtime; missing installations must fail before spawn.

import {
  AgentSessionAcquisitionRefusal,
  AgentSessionPreSpawnError,
  launchPreparationFailure
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError
} from '../../provider-relay/provider-relay-kept-rebind'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { restartPreparationGuard } from '../session/start/acp-restart-account'
import { acpPrivateTempConnect } from './acp-private-temp'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpKeptLaunch, AcpLaunchSpec, AcpPreparedAccount } from './acp-launch-contract'
import type { AcpStructuredConnection, ConnectAcpAgent } from '../process/acp-structured-connection'

import {
  shouldSkipAcpSessionMigration,
  type AcpSessionMigrationLaunch
} from './acp-session-store-migration'

type StoreLaunchBase = AcpSessionMigrationLaunch & {
  args?: string[]
  env: Record<string, string>
  command?: string
  prefixArgs?: readonly string[]
  configuredProgram?: string
  envToDelete?: readonly string[]
  spec: {
    prepareSessionStore?: AcpLaunchSpec['prepareSessionStore']
    conversationBackend?: AcpLaunchSpec['conversationBackend']
  }
  accountHome?: AcpStructuredLaunch['accountHome']
  kept?: AcpKeptLaunch
}

export function prepareAcpStructuredLaunch(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'resolveLaunch'>,
  acquire: Pick<
    StructuredAgentSessionAcquireInput,
    'identity' | 'spawnToken' | 'permissionMode' | 'restartAccountCurrent'
  >,
  closedBeforeSpawn: () => void
): Promise<AcpStructuredLaunch> {
  const resolveLaunch = () =>
    deps.resolveLaunch({
      identity: acquire.identity,
      spawnToken: acquire.spawnToken,
      ...(acquire.permissionMode ? { permissionMode: acquire.permissionMode } : {})
    })
  return prepareAcpLaunch(resolveLaunch, closedBeforeSpawn, restartPreparationGuard(acquire))
}

const prepareAccount = (
  prepare: NonNullable<AcpLaunchSpec['account']['prepare']>,
  launch: StoreLaunchBase,
  closedBeforeSpawn: () => void
) =>
  prepare(launch.env, launch.antigravityChatAuth, closedBeforeSpawn, 'chat', launch.envToDelete, {
    command: launch.command,
    prefixArgs: launch.prefixArgs,
    explicitCommand: Boolean(launch.configuredProgram)
  })

/** Prepares the backend the launch resolved to, which the chat's account home pins. */
export async function prepareAcpLaunch<
  Launch extends StoreLaunchBase & {
    command: string
    spec: {
      command: string
      managedRuntime?: Pick<NonNullable<AcpLaunchSpec['managedRuntime']>, 'label'>
      startSharedProcess?: AcpLaunchSpec['startSharedProcess']
      account: Pick<AcpLaunchSpec['account'], 'prepare'>
      launchAccount?: Pick<NonNullable<AcpLaunchSpec['launchAccount']>, 'directLoginRevision'>
    }
    release?: () => Promise<void>
    preparedAccount?: AcpPreparedAccount
  }
>(
  resolve: () => Promise<Launch>,
  closedBeforeSpawn: () => void,
  check?: (launch: Launch, prepared: boolean) => void
): Promise<Launch> {
  const preparationFailure = preparationFailureFor(closedBeforeSpawn)
  const launch = await resolve().catch(preparationFailure)
  const { spec } = launch
  try {
    closedBeforeSpawn()
    check?.(launch, false)
    let kept = launch.kept
    // Only a missed lookup returns the bare command; explicit Command settings resolve or fail.
    if (spec.managedRuntime && launch.command === spec.command) {
      if (!kept) {
        throw new AgentSessionPreSpawnError(
          new Error(`${spec.managedRuntime.label} is not installed on this host`),
          { reason: 'runtimeNotInstalled' }
        )
      }
      kept = 'only'
    }
    let next: Launch = kept !== launch.kept ? { ...launch, kept } : launch
    const directRevision = spec.launchAccount?.directLoginRevision?.()
    if (directRevision !== undefined) {
      next = { ...next, preparedDirectLoginRevision: directRevision }
    }
    const { prepare } = spec.account
    if (prepare && next.kept !== 'only') {
      const preparedAccount = await prepareAccount(prepare, next, closedBeforeSpawn).catch(
        (error: unknown) => (next.kept ? ('keptOnly' as const) : preparationFailure(error))
      )
      closedBeforeSpawn()
      if (preparedAccount === 'keptOnly') {
        return { ...next, kept: 'only' }
      }
      if (preparedAccount) {
        next = { ...next, preparedAccount }
      }
    }
    const sharedStart = next.kept ? undefined : spec.startSharedProcess?.(next)
    await sharedStart?.catch(preparationFailure)
    closedBeforeSpawn()
    check?.(next, true)
    return await applyAcpSessionStore(next, closedBeforeSpawn, preparationFailure)
  } catch (error) {
    // Nothing has spawned yet, so a failure from here on removes the launch's own files at once.
    void launch.release?.().catch(() => undefined)
    throw error
  }
}

async function applyAcpSessionStore<Launch extends StoreLaunchBase>(
  launch: Launch,
  closedBeforeSpawn: () => void,
  onFailure: (error: unknown) => never
): Promise<Launch> {
  const { prepareSessionStore } = launch.spec
  if (
    !prepareSessionStore ||
    !launch.sessionId ||
    !launch.dataDirectory ||
    launch.kept === 'only'
  ) {
    return launch
  }
  const store = await prepareSessionStore({
    sessionId: launch.sessionId,
    dataDirectory: launch.dataDirectory,
    accountHome: launch.accountHome,
    env: launch.env,
    antigravityChatAuth: launch.antigravityChatAuth,
    resumeNativeId: shouldSkipAcpSessionMigration(launch) ? undefined : launch.resume?.sessionId,
    assertCurrent: closedBeforeSpawn
  }).catch((error: unknown) => (launch.kept ? ('keptOnly' as const) : onFailure(error)))
  closedBeforeSpawn()
  if (store === 'keptOnly') {
    return { ...launch, kept: 'only' }
  }
  const prevCount = launch.sessionStoreArgs?.length ?? 0
  const baseArgs = prevCount > 0 && launch.args ? launch.args.slice(0, -prevCount) : launch.args
  const nextArgs = store?.args?.length ? store.args : undefined
  return {
    ...launch,
    ...(baseArgs && (nextArgs || prevCount > 0)
      ? { args: nextArgs ? [...baseArgs, ...nextArgs] : baseArgs }
      : {}),
    sessionStoreArgs: nextArgs,
    commitSessionMigration: store?.commitMigration,
    discardSessionMigration: store?.discardMigration
  }
}

function preparationFailureFor(closedBeforeSpawn: () => void) {
  return (error: unknown): never => {
    closedBeforeSpawn()
    // Kept-relay settlement refusals match launchRelayedAcpAgent instead of misreporting launch preparation.
    if (
      error instanceof KeptProviderRelayUnreachableError ||
      error instanceof KeptProviderRelayEndedError
    ) {
      throw new AgentSessionPreSpawnError(error)
    }
    // An account that can't sign in says so, as the agent itself would.
    throw error instanceof AgentSessionAcquisitionRefusal && error.reason === 'notSignedIn'
      ? error
      : launchPreparationFailure(error)
  }
}

/** Right before the spawn, with nothing awaited after it: a login prepared for a selection that
 *  was replaced meanwhile is prepared once more, so the chat starts on the new one. */
export async function currentAcpLaunchAccount<
  Launch extends StoreLaunchBase & Pick<AcpStructuredLaunch, 'spec' | 'preparedAccount' | 'release'>
>(
  launch: Launch,
  closedBeforeSpawn: () => void,
  options?: { force?: boolean; assertRestart?: (prepared?: AcpPreparedAccount) => void }
): Promise<Launch> {
  const failBeforeSpawn = preparationFailureFor(closedBeforeSpawn)
  const prepared = launch.preparedAccount
  const account = launch.spec.launchAccount
  const foreign = Boolean(prepared && 'foreign' in prepared)
  const usesLaunchAccount = !foreign && account?.usedBy?.(launch) !== false
  try {
    options?.assertRestart?.()
    let current = usesLaunchAccount ? account?.current() : undefined
    if (usesLaunchAccount && launch.spec.prepareSessionStore && current === '') {
      await account?.atLaunch().catch(failBeforeSpawn)
      closedBeforeSpawn()
      current = account?.current()
    }
    const { prepare } = launch.spec.account
    const directRevision = usesLaunchAccount ? account?.directLoginRevision?.() : undefined
    const directLoginChanged =
      directRevision !== undefined &&
      launch.preparedDirectLoginRevision !== undefined &&
      directRevision !== launch.preparedDirectLoginRevision
    const canPrepare = Boolean(prepared && !foreign && prepare)
    const accountChanged =
      canPrepare &&
      current != null &&
      prepared !== undefined &&
      !('foreign' in prepared) &&
      (current !== prepared.target || (prepared.key !== current && account?.target?.() === current))
    const needsPrepare =
      canPrepare && (options?.force === true || accountChanged || directLoginChanged)
    const needsStoreRefresh = Boolean(
      launch.spec.prepareSessionStore &&
      (needsPrepare || directLoginChanged || options?.force === true)
    )
    if (!needsPrepare && !needsStoreRefresh) {
      return launch
    }
    let next: Launch =
      directRevision !== undefined
        ? { ...launch, preparedDirectLoginRevision: directRevision }
        : launch
    if (needsPrepare && prepare) {
      const again = await prepareAccount(prepare, next, closedBeforeSpawn).catch(failBeforeSpawn)
      closedBeforeSpawn()
      if (again) {
        options?.assertRestart?.(again)
        next = { ...next, preparedAccount: again }
      }
    }
    if (needsStoreRefresh) {
      return await applyAcpSessionStore(next, closedBeforeSpawn, failBeforeSpawn)
    }
    return next
  } catch (error) {
    void launch.release?.().catch(() => undefined)
    throw error
  }
}

/** Releases the launch's files once the child exits, or at once when it never spawned. */
export function acpReleaseWithChild<
  Args extends unknown[],
  Connection extends Pick<AcpStructuredConnection, 'onExit'>
>(
  connect: (...args: Args) => Connection,
  release: (() => Promise<void>) | undefined
): (...args: Args) => Connection {
  if (!release) {
    return connect
  }
  return (...args) => {
    try {
      const connection = connect(...args)
      connection.onExit(() => void release().catch(() => undefined))
      return connection
    } catch (error) {
      void release().catch(() => undefined)
      throw error
    }
  }
}

/** The connect function a launch spawns through: private temp folder, and its files released with the child. */
export async function acpLaunchConnect<
  Connection extends Pick<AcpStructuredConnection, 'onExit'> = AcpStructuredConnection
>(
  deps: Parameters<typeof acpPrivateTempConnect<Connection>>[0],
  launch: Pick<AcpStructuredLaunch, 'release'>,
  closedBeforeSpawn: () => void
): Promise<ConnectAcpAgent<Connection>> {
  const connect = deps.spec.privateTempDirectory
    ? await acpPrivateTempConnect(deps, closedBeforeSpawn).catch((error: unknown) => {
        void launch.release?.().catch(() => undefined)
        throw error
      })
    : (...args: Parameters<ConnectAcpAgent<Connection>>) => {
        closedBeforeSpawn()
        return deps.connect(...args)
      }
  return acpReleaseWithChild(connect, launch.release)
}

/** Reserve the actual fallback across its last preparation and the child spawn handshake. */
export async function connectAcpWithSpawnAdmission(
  admit: (() => Promise<() => void>) | undefined,
  releaseLaunch: (() => Promise<void>) | undefined,
  connect: () => Promise<AcpStructuredConnection>
): Promise<AcpStructuredConnection> {
  const release = admit
    ? await admit().catch(async (error: unknown) => {
        await releaseLaunch?.().catch(() => undefined)
        throw new AgentSessionPreSpawnError(error)
      })
    : undefined
  try {
    const connection = await connect()
    if (release) {
      void connection.spawned.then(release, release)
    }
    return connection
  } catch (error) {
    release?.()
    throw error
  }
}
