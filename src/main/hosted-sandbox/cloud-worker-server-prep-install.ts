// The desktop's check before a worker starts in an Orca Cloud workspace (see
// cloud-workspaces/cloud-worker-server-prep.ts): wake it if it sleeps, then refuse at once when the
// worker's agent isn't signed in there, rather than leave the worker at a login prompt.
import {
  HOST_AGENT_SIGN_IN_AGENTS,
  HOST_AGENT_SIGN_IN_AGENT_NAME,
  type HostAgentSignInAgent,
  type HostAgentSignInReport
} from '../../shared/host-agent-sign-in-status'
import { isOrcaCloudRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/orca-cloud-environment-name'
import { resolveEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { withCloudPairingMark } from '../cloud-workspaces/cloud-paired-environment-ids'
import {
  setCloudWorkerServerPrep,
  type CloudWorkerServerPrep
} from '../cloud-workspaces/cloud-worker-server-prep'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

const SIGN_IN_READ_TIMEOUT_MS = 30_000
const NOTHING_STARTED = { effectsApplied: false } as const

export type CloudWorkerServerPrepDeps = {
  /** Whether this saved server is an Orca Cloud workspace (owned or paired). */
  isCloudWorkspace: (environmentId: string) => Promise<boolean>
  /** Wakes it if it sleeps and resolves once it is up; throws when it can't be woken. */
  wake: (environmentId: string) => Promise<void>
  /** Its agents' sign-in verdicts; null when it can't say. */
  readSignIn: (environmentId: string) => Promise<HostAgentSignInReport | null>
}

function signInAgent(agent: string | undefined): HostAgentSignInAgent | null {
  return HOST_AGENT_SIGN_IN_AGENTS.find((known) => known === agent) ?? null
}

export function createCloudWorkerServerPrep(
  deps: CloudWorkerServerPrepDeps
): CloudWorkerServerPrep {
  return async ({ environmentId, serverName, agent }) => {
    if (!(await deps.isCloudWorkspace(environmentId))) {
      return
    }
    try {
      await deps.wake(environmentId)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new OrchestrationError(
        'cloud_workspace_asleep',
        `Orca couldn't wake the Orca Cloud workspace ${serverName} (${reason}). Nothing was started; try again, or open the workspace in Orca first.`,
        { ...NOTHING_STARTED, server: serverName }
      )
    }
    const checked = signInAgent(agent)
    if (!checked) {
      return
    }
    const report = await deps.readSignIn(environmentId).catch(() => null)
    const entry = report?.agents.find((candidate) => candidate.agent === checked)
    if (entry?.state === 'signedOut') {
      const name = HOST_AGENT_SIGN_IN_AGENT_NAME[checked]
      throw new OrchestrationError(
        'cloud_agent_signed_out',
        `${name} isn't signed in on the Orca Cloud workspace ${serverName}, so a worker there would wait at a login prompt. Sign in to ${name} in that workspace, then start the worker again. Nothing was started.`,
        { ...NOTHING_STARTED, server: serverName, agent: checked }
      )
    }
  }
}

/** Desktop wiring for the start check: owned workspaces wake through their recipe VM, paired ones
 *  through the control plane. */
export function installCloudBotWork(userDataPath: string): () => void {
  setCloudWorkerServerPrep(
    createCloudWorkerServerPrep({
      isCloudWorkspace: async (environmentId) =>
        isOrcaCloudRuntimeEnvironment(
          withCloudPairingMark(await resolveEnvironment(userDataPath, environmentId))
        ),
      wake: async (environmentId) => {
        // Loaded on first use: the wake paths pull in the VM and control plane stacks.
        const { wakeCloudWorkspaceServer } = await import('./cloud-workspace-server-wake')
        await wakeCloudWorkspaceServer(userDataPath, environmentId)
      },
      readSignIn: async (environmentId) => {
        const { callRuntimeEnvironment } =
          await import('../ipc/runtime-environments/requests/runtime-environment-transport-routing')
        const response = await callRuntimeEnvironment(
          userDataPath,
          environmentId,
          'accounts.agentSignInStatus',
          {},
          SIGN_IN_READ_TIMEOUT_MS
        )
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: accounts.agentSignInStatus answers a HostAgentSignInReport; only its agents' states are read.
        return response.ok ? (response.result as HostAgentSignInReport) : null
      }
    })
  )
  return () => setCloudWorkerServerPrep(null)
}
