import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
function serverLabel(environmentId: string): string {
  return selectExecutionHostDisplayLabel(
    useAppStore.getState(),
    toRuntimeExecutionHostId(environmentId)
  )
}

/** Android on a paired server streams over scrcpy, which has no port to forward here yet. */
export function serverAndroidUnsupportedError(environmentId: string): Error {
  return new Error(
    translate(
      'auto.lib.simulator.runtime.emulatorRuntimeAttach.serverAndroid',
      "Android emulators on {{host}} aren't supported yet. Pick an iOS simulator.",
      { host: serverLabel(environmentId) }
    )
  )
}

export async function assertServerStreamForwardable(environmentId: string): Promise<void> {
  const supported =
    window.api?.runtimeEnvironments?.portForwards !== undefined &&
    (await runtimeEnvironmentSupportsCapability(
      environmentId,
      NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
    ))
  if (!supported) {
    throw new Error(
      translate(
        'auto.lib.simulator.runtime.emulatorRuntimeAttach.updateServer',
        "Couldn't show {{host}}'s simulator here. Update Orca on {{host}} and try again.",
        { host: serverLabel(environmentId) }
      )
    )
  }
}
