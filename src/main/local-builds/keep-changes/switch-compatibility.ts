import { SCHEMA_VERSION } from '#shared/orca-profiles/constants'
import { getLocalBuildCompatibilityError } from '#shared/remote-runtime/orcad-distribution/local-build-compatibility'
import { getLiveDaemonProtocols } from '../local-build-compatibility'
import { KeepChangesStop } from './keep-changes-stop'
import { readAppCompatibility } from './package-update'

/** Stops when the other app could not open the saved data or keep the running terminals. */
export async function assertCanSwitchTo(appPath: string): Promise<void> {
  const target = await readAppCompatibility(appPath)
  if (getLocalBuildCompatibilityError(target, SCHEMA_VERSION, [])) {
    throw new KeepChangesStop('incompatible')
  }
  const live = await getLiveDaemonProtocols()
  if (getLocalBuildCompatibilityError(target, SCHEMA_VERSION, live.protocols)) {
    throw new KeepChangesStop('open-terminals')
  }
}
