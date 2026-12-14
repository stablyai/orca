import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { prependTopoCliDirToChildPath } from '../../cli/launchers/topo-cli-child-path'

/** Prechecks that shell out to `topo` need this app's CLI on PATH, as its terminals have it. */
export function localPrecheckEnv(): NodeJS.ProcessEnv {
  if (!hasAppEnvironment()) {
    return process.env
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  const app = getAppEnvironment()
  prependTopoCliDirToChildPath(env, {
    isPackaged: app.isPackaged(),
    userDataPath: app.getPath('userData'),
    resourcesPath: process.resourcesPath ?? null
  })
  return env
}
