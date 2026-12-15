import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { TOPOD_CLI_PACKAGE_FILENAME } from '../../../shared/remote-runtime/topod-distribution/topod-artifacts'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { createNodeServiceEnvironment } from '../../backend/node-service-environment'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { resolveTopodInstallRoot, resolveTopodPath } from './topod-app-paths'
import { getTopodCliLauncherPath } from '../serve-startup/topod-cli-launcher'
import { createTopodSecretStore, type TopodSecretStore } from '../credentials/topod-secret-store'
import { setSpeechServiceFactories } from '../../speech/speech-runtime-service'
import { topodSpeechServiceFactories } from './topod-speech-services'
import { enableOsTrustForTopoRequests } from '../../network/node-system-ca'

let quitRegisteredHandlers = (): void => {}

export function runTopodQuitHandlers(): void {
  quitRegisteredHandlers()
}

function createNodeAppEnvironment(): AppEnvironment {
  const host = createNodeServiceEnvironment({
    getPath: resolveTopodPath,
    getAppPath: () => resolveTopodInstallRoot(),
    getVersion: () => process.env.TOPO_VERSION ?? '0.0.0-topod',
    isPackaged: () => true,
    getCliLauncherPath: getTopodCliLauncherPath
  })
  quitRegisteredHandlers = host.runQuitHandlers
  return host.environment
}

let topodSecretStore: TopodSecretStore | null = null

export async function prepareTopodSecretStore(
  keyDir: string,
  userDataPath: string
): Promise<boolean> {
  if (!topodSecretStore) {
    throw new Error('topod_secret_store_not_installed — call installTopodHostAdapters() first')
  }
  return topodSecretStore.prepare({ keyDir, userDataPath })
}

/** Stamp the bundle’s own release so inherited desktop versions cannot misidentify this server. */
export function stampTopodAppVersion(installRoot: () => string = resolveTopodInstallRoot): void {
  let version: unknown
  try {
    const path = join(installRoot(), ...TOPOD_CLI_PACKAGE_FILENAME.split('/'))
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    version = parsed && typeof parsed === 'object' && 'version' in parsed ? parsed.version : null
  } catch {
    return
  }
  if (typeof version === 'string' && version.length > 0) {
    process.env.TOPO_APP_VERSION = version
  }
}

export function installTopodHostAdapters(): void {
  enableOsTrustForTopoRequests()
  stampTopodAppVersion()
  setAppEnvironment(createNodeAppEnvironment())
  topodSecretStore = createTopodSecretStore()
  setSecretStore(topodSecretStore)
  setSpeechServiceFactories(topodSpeechServiceFactories)
}
