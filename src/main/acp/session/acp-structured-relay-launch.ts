// A structured launch's spawn inputs, and its agent started under the terminal host (or the kept one
// reattached) when relaying is available here.
import { launchRelayedAcpAgent } from '../process/acp-kept-agent'
import { acpKeptLaunchAccount } from '../process/acp-kept-launch-permission'
import {
  acpLaunchConnect,
  currentAcpLaunchAccount
} from '../launch/acp-structured-launch-preparation'
import {
  holdCursorLoginAcrossSpawn,
  releaseCursorLoginAcrossSpawn
} from '../../cursor-accounts/cursor-login-selection'
import {
  acpProcessEnvironment,
  type AcpStructuredLaunch
} from '../launch/acp-structured-launch-resolution'
import { acpSharedToolLaunch } from './acp-shared-tool-launch'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

export async function relayAcpStructuredLaunch(
  input: {
    acquire: StructuredAgentSessionAcquireInput
    deps: AcpStructuredSessionAdapterDeps
    abandoned: () => boolean
  },
  launch: AcpStructuredLaunch,
  closedBeforeSpawn: () => void
) {
  const sessionId = input.acquire.identity.sessionId
  const { spec } = launch
  // Keep the last abort check and spawn synchronous when no temp directory is needed.
  const { connect, tempEnv, discardTemp, beforeHostSpawn, beforeDirectSpawn } =
    await acpLaunchConnect(input.deps, launch, closedBeforeSpawn, sessionId)
  const { command, args, cwd } = launch
  const { env, envToDelete } = acpProcessEnvironment(launch)
  // The terminal host spawns a relayed agent itself, so it gets the private temp folder here.
  const processLaunch = { command, args, cwd, env: { ...env, ...tempEnv }, envToDelete }
  const shared = acpSharedToolLaunch(launch, { sessionId })
  try {
    // A relayed agent spawns before the connection, so its login follows a newer selection first.
    let accountReady = spec.launchAccount
      ? await shared.beforeSpawn(currentAcpLaunchAccount(launch, closedBeforeSpawn))
      : launch
    // The selection may move while the host start is awaited; the spawn follows it.
    const beforeRelaySpawn = async () => {
      await beforeHostSpawn?.()
      if (spec.launchAccount) {
        accountReady = await currentAcpLaunchAccount(accountReady, closedBeforeSpawn)
        if (spec.agent === 'cursor') {
          holdCursorLoginAcrossSpawn(sessionId)
        }
      }
      return accountReady.preparedAccount
    }
    const relayed = await shared.relay((kept) =>
      launchRelayedAcpAgent(
        input,
        { ...kept, preparedAccount: accountReady.preparedAccount },
        processLaunch,
        beforeRelaySpawn
      )
    )
    if (!relayed) {
      await beforeDirectSpawn()
    }
    // The last wait before the synchronous spawn; a relayed agent already runs on its login.
    const ready = relayed
      ? accountReady
      : await shared.beforeSpawn(currentAcpLaunchAccount(accountReady, closedBeforeSpawn))
    if (!relayed && spec.agent === 'cursor') {
      holdCursorLoginAcrossSpawn(sessionId)
    }
    // A kept agent runs on the login it was spawned on, which its note names.
    const spawning =
      relayed?.reattached && spec.launchAccount
        ? { ...ready, keptAccount: acpKeptLaunchAccount(relayed.child.attachResult?.launchNote) }
        : ready
    return { connect, processLaunch, shared, relayed, spawning, discardTemp }
  } catch (error) {
    releaseCursorLoginAcrossSpawn(sessionId)
    discardTemp()
    throw error
  }
}
