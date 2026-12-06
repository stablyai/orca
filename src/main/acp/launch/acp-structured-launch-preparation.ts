// Startup never installs a managed runtime; missing installations must fail before spawn.

import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionAcquisitionRefusal,
  AgentSessionPreSpawnError,
  launchPreparationFailure
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { acpPrivateTempConnect } from './acp-private-temp'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpKeptLaunch, AcpLaunchSpec, AcpPreparedAccount } from './acp-launch-contract'
import type { AcpStructuredConnection, ConnectAcpAgent } from '../process/acp-structured-connection'

export function prepareAcpStructuredLaunch(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'resolveLaunch'>,
  acquire: Pick<StructuredAgentSessionAcquireInput, 'identity' | 'spawnToken' | 'permissionMode'>,
  closedBeforeSpawn: () => void
): Promise<AcpStructuredLaunch> {
  const resolveLaunch = () =>
    deps.resolveLaunch({
      identity: acquire.identity,
      spawnToken: acquire.spawnToken,
      ...(acquire.permissionMode ? { permissionMode: acquire.permissionMode } : {})
    })
  return prepareAcpLaunch(resolveLaunch, closedBeforeSpawn)
}

/** Prepares the backend the launch resolved to, which the chat's account home pins. */
export async function prepareAcpLaunch<
  Launch extends {
    command: string
    args?: string[]
    env: Record<string, string>
    envToDelete?: readonly string[]
    spec: {
      command: string
      managedRuntime?: Pick<NonNullable<AcpLaunchSpec['managedRuntime']>, 'label'>
      account: Pick<AcpLaunchSpec['account'], 'prepare'>
      launchAccount?: Pick<NonNullable<AcpLaunchSpec['launchAccount']>, 'directLoginRevision'>
      prepareSessionStore?: AcpLaunchSpec['prepareSessionStore']
    }
    sessionId?: string
    dataDirectory?: string
    accountHome?: AcpStructuredLaunch['accountHome']
    resume?: Pick<NonNullable<AcpStructuredLaunch['resume']>, 'sessionId'> | null
    antigravityChatAuth?: AntigravityChatAuthConfig
    release?: () => Promise<void>
    preparedAccount?: AcpPreparedAccount
    preparedDirectLoginRevision?: number
    sessionStoreArgs?: readonly string[]
    commitSessionMigration?: () => Promise<void>
    kept?: AcpKeptLaunch
  }
>(resolve: () => Promise<Launch>, closedBeforeSpawn: () => void): Promise<Launch> {
  const preparationFailure = preparationFailureFor(closedBeforeSpawn)
  const launch = await resolve().catch(preparationFailure)
  const { spec } = launch
  // Nothing has spawned yet, so a failure from here on removes the launch's own files at once.
  const failBeforeSpawn = (error: unknown): never => {
    void launch.release?.().catch(() => undefined)
    throw error
  }
  try {
    closedBeforeSpawn()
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
      const preparedAccount = await prepare(
        next.env,
        next.antigravityChatAuth,
        closedBeforeSpawn,
        'chat',
        next.envToDelete
      ).catch((error: unknown) => {
        // A kept agent already runs on its login: only its reattach goes on, never a spawn.
        if (next.kept) {
          return 'keptOnly' as const
        }
        return preparationFailure(error)
      })
      closedBeforeSpawn()
      if (preparedAccount === 'keptOnly') {
        return { ...next, kept: 'only' }
      }
      if (preparedAccount) {
        next = { ...next, preparedAccount }
      }
    }
    return await applyAcpSessionStore(next, closedBeforeSpawn, preparationFailure)
  } catch (error) {
    return failBeforeSpawn(error)
  }
}

async function applyAcpSessionStore<
  Launch extends {
    args?: string[]
    env: Record<string, string>
    spec: { prepareSessionStore?: AcpLaunchSpec['prepareSessionStore'] }
    sessionId?: string
    dataDirectory?: string
    accountHome?: AcpStructuredLaunch['accountHome']
    antigravityChatAuth?: AntigravityChatAuthConfig
    resume?: Pick<NonNullable<AcpStructuredLaunch['resume']>, 'sessionId'> | null
    sessionStoreArgs?: readonly string[]
    commitSessionMigration?: () => Promise<void>
    kept?: AcpKeptLaunch
  }
>(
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
    resumeNativeId: launch.resume?.sessionId,
    assertCurrent: closedBeforeSpawn
  }).catch((error: unknown) => {
    if (launch.kept) {
      return 'keptOnly' as const
    }
    return onFailure(error)
  })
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
    commitSessionMigration: store?.commitMigration
  }
}

function preparationFailureFor(closedBeforeSpawn: () => void) {
  return (error: unknown): never => {
    closedBeforeSpawn()
    // An account that can't sign in says so, as the agent itself would.
    throw error instanceof AgentSessionAcquisitionRefusal && error.reason === 'notSignedIn'
      ? error
      : launchPreparationFailure(error)
  }
}

/** Right before the spawn, with nothing awaited after it: a login prepared for a selection that
 *  was replaced meanwhile is prepared once more, so the chat starts on the new one. */
export async function currentAcpLaunchAccount<
  Launch extends Pick<
    AcpStructuredLaunch,
    | 'spec'
    | 'env'
    | 'antigravityChatAuth'
    | 'preparedAccount'
    | 'release'
    | 'sessionId'
    | 'dataDirectory'
    | 'accountHome'
    | 'preparedDirectLoginRevision'
    | 'sessionStoreArgs'
    | 'commitSessionMigration'
  > & {
    args?: string[]
    envToDelete?: readonly string[]
    kept?: AcpKeptLaunch
    resume?: Pick<NonNullable<AcpStructuredLaunch['resume']>, 'sessionId'> | null
  }
>(launch: Launch, closedBeforeSpawn: () => void, options?: { force?: boolean }): Promise<Launch> {
  const failBeforeSpawn = (error: unknown): never => {
    void launch.release?.().catch(() => undefined)
    return preparationFailureFor(closedBeforeSpawn)(error)
  }
  const prepared = launch.preparedAccount
  const account = launch.spec.launchAccount
  const foreign = Boolean(prepared && 'foreign' in prepared)
  const usesLaunchAccount = !foreign && account?.usedBy?.(launch) !== false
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
    (current !== prepared.target ||
      (prepared.key !== current && account?.target?.() === current))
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
    const again = await prepare(
      next.env,
      next.antigravityChatAuth,
      closedBeforeSpawn,
      'chat',
      next.envToDelete
    ).catch(failBeforeSpawn)
    closedBeforeSpawn()
    if (again) {
      next = { ...next, preparedAccount: again }
    }
  }
  return needsStoreRefresh
    ? await applyAcpSessionStore(next, closedBeforeSpawn, failBeforeSpawn)
    : next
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
