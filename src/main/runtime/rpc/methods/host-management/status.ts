import { defineMethod } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  hookQuestionHostId,
  readOpenHookQuestion
} from '../../../../agent-hooks/installation/agent-hook-open-question'
import { isWslHostOrcadProcessAsync } from '../../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { getRemoteServerUpdaterSnapshot } from '../../../hosts/management/remote-server-updater'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { StatusGetParams } from '../../../../../shared/rpc-contract/host-management/status-params'
import { readHostMachineWithin } from '../../../hosts/platform-probe/runtime-host-machine'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../../../hosts/platform-probe/runtime-machine-name'
import { ensureBundledMobileWebBundleCheckedAsync } from '../mobile-delivery/bundled-mobile-web-bundle'
import { warmGitBashAvailabilityWithin } from '../../../../pty/shell-startup/git-bash'
import { sessionTabsHideAllAgentSessions } from '../session-tabs/session-tab-agent-status-projection'

/** What a connecting script or agent is told: the id of this host's open hook question. */
async function openHookQuestionForStatus(
  runtime: OrcaRuntimeService,
  installationId: string | undefined
): Promise<RuntimeStatus['hookQuestion'] | null> {
  const question = readOpenHookQuestion(
    runtime.requireStore().getSettings(),
    hookQuestionHostId(installationId)
  )
  // A WSL host's hooks belong to the desktop's relay, as for the question calls.
  return question && !(await isWslHostOrcadProcessAsync()) ? { id: question.id } : null
}

export const STATUS_METHODS = [
  defineMethod({
    name: 'status.get',
    permission: 'workspace',
    params: StatusGetParams,
    handler: async (
      params,
      { runtime, pairedDeviceId, clientKind, clientCapabilities, plugin }
    ) => {
      // Why: a liveness probe needs only an answer; the full status is ~12 KB on every idle probe.
      if (params.probe === true) {
        return { runtimeId: runtime.getRuntimeId(), graphStatus: runtime.getGraphStatus() }
      }
      // Bound friendly-name waiting below the CLI status timeout; slow lookup falls back to hostname, never host-down.
      // Hardware shares that bound; a slow first probe omits hostMachine until a later read.
      const [, hostMachine] = await Promise.all([
        runtime.machineNameReady(),
        readHostMachineWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
        ensureBundledMobileWebBundleCheckedAsync(),
        warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
      ])
      const snapshot = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
      const hostDescriptor = getPublishedHostDescriptor(runtime.getRuntimeId())
      // Present only on a host that is new to Orca and still unanswered, so every other status is unchanged.
      const hookQuestion =
        AGENT_HOOK_CONSENT_ACTIVE && clientKind !== 'mobile' && plugin === undefined
          ? await openHookQuestionForStatus(runtime, hostDescriptor?.installationId)
          : null
      return {
        ...runtime.getStatus(),
        ...(hostDescriptor ? { hostDescriptor } : {}),
        ...(hostMachine ? { hostMachine } : {}),
        ...(hookQuestion ? { hookQuestion } : {}),
        ...(pairedDeviceId ? { pairedDeviceId } : {}),
        // A phone holding a desktop pairing link sees no chats; this tells it why.
        ...(sessionTabsHideAllAgentSessions(clientKind, clientCapabilities)
          ? { agentSessionsHidden: true }
          : {}),
        appVersion: snapshot.appVersion,
        remoteUpdateSupport: snapshot.support
      }
    }
  })
]
