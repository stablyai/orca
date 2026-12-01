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
    env: Record<string, string>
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
        closedBeforeSpawn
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
      return preparedAccount ? { ...launch, preparedAccount } : launch
    }
    return kept !== launch.kept ? { ...launch, kept } : launch
  } catch (error) {
    return failBeforeSpawn(error)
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
    'spec' | 'env' | 'antigravityChatAuth' | 'preparedAccount' | 'release'
  >
>(launch: Launch, closedBeforeSpawn: () => void): Promise<Launch> {
  const prepared = launch.preparedAccount
  const current = launch.spec.launchAccount?.current()
  const { prepare } = launch.spec.account
  if (
    !prepared ||
    'foreign' in prepared ||
    !prepare ||
    current == null ||
    current === prepared.target
  ) {
    return launch
  }
  const again = await prepare(launch.env, launch.antigravityChatAuth, closedBeforeSpawn).catch(
    (error: unknown) => {
      void launch.release?.().catch(() => undefined)
      return preparationFailureFor(closedBeforeSpawn)(error)
    }
  )
  closedBeforeSpawn()
  return again ? { ...launch, preparedAccount: again } : launch
}

/** The saved account a launch's child runs on; none on a login no saved account names. */
export function acpLaunchAccountKey(
  launch: Pick<
    AcpStructuredLaunch,
    'spec' | 'antigravityChatAuth' | 'preparedAccount' | 'keptAccount'
  >
): string | undefined {
  if (launch.keptAccount !== undefined) {
    return launch.keptAccount ?? undefined
  }
  const account = launch.spec.launchAccount
  const prepared = launch.preparedAccount
  // A launch on another home or store, which no saved account names, records none.
  if (account?.usedBy?.(launch) === false || (prepared && 'foreign' in prepared)) {
    return undefined
  }
  return prepared?.key ?? account?.current() ?? undefined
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

/** The connect function a launch spawns through, and the private temp folder's environment for a
 *  spawn the terminal host makes; the launch's files are released with the child. */
export async function acpLaunchConnect<
  Connection extends Pick<AcpStructuredConnection, 'onExit'> = AcpStructuredConnection
>(
  deps: Parameters<typeof acpPrivateTempConnect<Connection>>[0] & {
    spec: Pick<AcpLaunchSpec, 'agent' | 'privateTempDirectory'>
  },
  launch: Pick<AcpStructuredLaunch, 'release'>,
  closedBeforeSpawn: () => void,
  sessionId: string
): Promise<{
  connect: ConnectAcpAgent<Connection>
  tempEnv: Record<string, string>
  /** For a launch that never connects: its private temp folder goes. */
  discardTemp: () => void
  /** Right before the terminal host spawns a fresh agent: the chat's temp folder is emptied. */
  beforeHostSpawn?: () => Promise<void>
  /** Before a direct spawn: its private temp folder made ready. */
  beforeDirectSpawn: () => Promise<void>
}> {
  const temp = deps.spec.privateTempDirectory
    ? await acpPrivateTempConnect(deps, closedBeforeSpawn, sessionId).catch((error: unknown) => {
        void launch.release?.().catch(() => undefined)
        throw error
      })
    : null
  const connect =
    temp?.connect ??
    ((...args: Parameters<ConnectAcpAgent<Connection>>) => {
      closedBeforeSpawn()
      return deps.connect(...args)
    })
  return {
    connect: acpReleaseWithChild(connect, launch.release),
    tempEnv: temp?.env ?? {},
    discardTemp: temp?.discard ?? (() => {}),
    ...(temp ? { beforeHostSpawn: temp.beforeHostSpawn } : {}),
    beforeDirectSpawn: temp?.beforeDirectSpawn ?? (async () => {})
  }
}
