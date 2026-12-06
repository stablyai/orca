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
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

/** Applies account-scoped env/args/home overrides from `preparedAccount` immutably onto `launch`. */
export function applyPreparedAccountToLaunch<
  Launch extends {
    env: Record<string, string>
    envToDelete?: readonly string[]
    args?: string[]
    accountHome?: AgentSessionAccountHome
    preparedAccount?: AcpPreparedAccount
  }
>(launch: Launch, prepared: AcpPreparedAccount | undefined): Launch {
  if (!prepared) {
    return launch
  }
  if ('foreign' in prepared) {
    return { ...launch, preparedAccount: prepared }
  }
  const hasPatch =
    prepared.envPatch !== undefined ||
    prepared.envToDeletePatch !== undefined ||
    prepared.argsOverride !== undefined ||
    prepared.accountHomeOverride !== undefined
  if (!hasPatch) {
    return { ...launch, preparedAccount: prepared }
  }
  const nextEnv: Record<string, string> = { ...launch.env }
  const nextDelete = new Set<string>(launch.envToDelete ?? [])
  const isWin = process.platform === 'win32'
  if (prepared.envToDeletePatch?.length) {
    const dropUpper = isWin ? new Set(prepared.envToDeletePatch.map((k) => k.toUpperCase())) : null
    for (const key of Object.keys(nextEnv)) {
      if (dropUpper ? dropUpper.has(key.toUpperCase()) : prepared.envToDeletePatch.includes(key)) {
        delete nextEnv[key]
      }
    }
    for (const key of prepared.envToDeletePatch) {
      nextDelete.add(key)
    }
  }
  if (prepared.envPatch) {
    const patchKeys = Object.keys(prepared.envPatch)
    if (isWin) {
      const patchUpper = new Set(patchKeys.map((k) => k.toUpperCase()))
      for (const existing of Object.keys(nextEnv)) {
        if (patchUpper.has(existing.toUpperCase()) && !(existing in prepared.envPatch)) {
          delete nextEnv[existing]
          nextDelete.add(existing)
        }
      }
    }
    for (const key of patchKeys) {
      nextDelete.delete(key)
      nextEnv[key] = prepared.envPatch[key]!
    }
  }
  return {
    ...launch,
    env: nextEnv,
    envToDelete: [...nextDelete],
    ...(prepared.argsOverride ? { args: [...prepared.argsOverride] } : {}),
    ...(prepared.accountHomeOverride ? { accountHome: prepared.accountHomeOverride } : {}),
    preparedAccount: prepared
  }
}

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
    env: Record<string, string>
    envToDelete?: readonly string[]
    spec: {
      command: string
      managedRuntime?: Pick<NonNullable<AcpLaunchSpec['managedRuntime']>, 'label'>
      account: Pick<AcpLaunchSpec['account'], 'prepare'>
    }
    antigravityChatAuth?: AntigravityChatAuthConfig
    release?: () => Promise<void>
    preparedAccount?: AcpPreparedAccount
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
    const { prepare } = spec.account
    if (prepare && kept !== 'only') {
      const preparedAccount = await prepare(
        launch.env,
        launch.antigravityChatAuth,
        closedBeforeSpawn,
        'chat',
        launch.envToDelete
      ).catch((error: unknown) => {
        // A kept agent already runs on its login: only its reattach goes on, never a spawn.
        if (kept) {
          return 'keptOnly' as const
        }
        return preparationFailure(error)
      })
      closedBeforeSpawn()
      if (preparedAccount === 'keptOnly') {
        return { ...launch, kept: 'only' }
      }
      return applyPreparedAccountToLaunch(launch, preparedAccount ?? undefined)
    }
    return kept !== launch.kept ? { ...launch, kept } : launch
  } catch (error) {
    return failBeforeSpawn(error)
  }
}

function preparationFailureFor(closedBeforeSpawn: () => void) {
  return (error: unknown): never => {
    closedBeforeSpawn()
    // An explicit refusal (missing pinned account, invalid proxy, not signed in) surfaces directly.
    throw error instanceof AgentSessionAcquisitionRefusal ? error : launchPreparationFailure(error)
  }
}

/** Right before the spawn, with nothing awaited after it: a login prepared for a selection that
 *  was replaced meanwhile is prepared once more, so the chat starts on the new one. */
export async function currentAcpLaunchAccount<
  Launch extends Pick<
    AcpStructuredLaunch,
    'spec' | 'env' | 'antigravityChatAuth' | 'preparedAccount' | 'release'
  > & {
    envToDelete?: readonly string[]
    args?: string[]
    accountHome?: AgentSessionAccountHome
  }
>(
  launch: Launch,
  closedBeforeSpawn: () => void,
  options?: { force?: boolean; sessionId?: string; pinnedAccountId?: string | null }
): Promise<Launch> {
  const prepared = launch.preparedAccount
  const current =
    options?.pinnedAccountId !== undefined && options.pinnedAccountId !== null
      ? options.pinnedAccountId
      : launch.spec.launchAccount?.current(options?.sessionId)
  const target =
    options?.pinnedAccountId !== undefined && options.pinnedAccountId !== null
      ? options.pinnedAccountId
      : launch.spec.launchAccount?.target?.(options?.sessionId)
  const { prepare } = launch.spec.account
  if (!prepared || 'foreign' in prepared || !prepare) {
    return launch
  }
  const alreadyCurrent =
    current == null ||
    (current === prepared.target && (prepared.key === current || target !== current))
  if (!options?.force && alreadyCurrent) {
    return launch
  }
  const again = await prepare(
    launch.env,
    launch.antigravityChatAuth,
    closedBeforeSpawn,
    'chat',
    launch.envToDelete
  ).catch((error: unknown) => {
    void launch.release?.().catch(() => undefined)
    return preparationFailureFor(closedBeforeSpawn)(error)
  })
  closedBeforeSpawn()
  return applyPreparedAccountToLaunch(launch, again ?? undefined)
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
