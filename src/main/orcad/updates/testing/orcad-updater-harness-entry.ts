// Proof-rig entry only, never built into a release: the server entry plus the updater wiring that
// production startup does not have yet. This registration moves into the real entry later.
import process from 'node:process'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { resolveUserDataPath } from '../../host-runtime/orcad-app-paths'
import { setOrcadBeforeStartHook } from '../../serve-startup/orcad-command-startup'
import { configureOrcadRemoteUpdaterForLaunch } from '../orcad-remote-updater-eligibility'

setOrcadBeforeStartHook((launch) =>
  configureOrcadRemoteUpdaterForLaunch(
    {
      platform: process.platform,
      arch: process.arch,
      supervisorOwned: launch.supervisorOwned,
      managed: Boolean(process.env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV])
    },
    {
      userDataPath: resolveUserDataPath(),
      installRoot: launch.installRoot,
      getShutdownTrigger: launch.getShutdownTrigger
    }
  )
)
// After the registration: the entry starts the server as it loads.
void import('../../main')
