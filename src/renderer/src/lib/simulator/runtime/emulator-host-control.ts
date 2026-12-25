import { translate } from '@/i18n/i18n'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { emulatorRuntimeTarget, emulatorServerLabel } from './emulator-runtime-target'

/** The host that runs the workspace's devices, once it is known to have the capability. */
export async function emulatorHostTarget(
  worktreeId: string,
  capability: RuntimeCapability
): Promise<RuntimeClientTarget> {
  const target = emulatorRuntimeTarget(worktreeId)
  const supported =
    target.kind === 'environment'
      ? await runtimeEnvironmentSupportsCapability(target.environmentId, capability)
      : (await ensureLocalRuntimeCapabilities())?.includes(capability)
  if (!supported) {
    const host = emulatorServerLabel(worktreeId)
    throw new Error(
      host
        ? translate('emulator.control.updateServer', 'Update Orca on {{host}} to use this.', {
            host
          })
        : translate('emulator.control.updateOrca', 'Restart Orca to use this.')
    )
  }
  return target
}
