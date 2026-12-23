/** Deploys a Bun server over SSH only with its Node partner installed first, and settles on Node if Bun cannot serve. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  mayRunOrcadOnBun,
  orcadRuntimePairOf
} from '../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { ORCAD_VERSION_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { errorMessage } from '../../../shared/errors/error-message'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import { readOrcadBunTemplate } from '../../orcad/artifact-slots/orcad-bun-template'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadHostTarget } from '../install/orcad-host-transport'
import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import {
  noteOrcadBunFailure,
  readOrcadRuntimeFallbackState,
  recordOrcadRuntimePair
} from '../activation/orcad-runtime-fallback-store'
import { orcadNodeRuntimeInstallOptions } from '../install/orcad-node-runtime-install-options'
import {
  deployOrcad,
  type OrcadDeployOptions,
  type OrcadDeployResult
} from '../install/orcad-remote-deploy'
import { installOrcadBundle } from '../install/orcad-remote-install'
import { preflightInstalledOrcad } from '../install/orcad-remote-preflight'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { withReclaimableOrcadFence } from './orcad-managed-wake'

type DeployInput = OrcadDeployOptions &
  Required<Pick<OrcadDeployOptions, 'localOrcadDir' | 'target'>>

/** The result, with the bundle the host was left on or offered last. */
type RuntimeDeploy = { result: OrcadDeployResult; localOrcadDir: string }

/** `localOrcadDir` is the Node bundle, which is also what every host without a Bun offer gets. */
export async function deployOrcadForHost(input: DeployInput): Promise<RuntimeDeploy> {
  const deploy = async (localOrcadDir: string): Promise<RuntimeDeploy> => ({
    result: await deployOrcad({ ...input, localOrcadDir }),
    localOrcadDir
  })
  const node = (): Promise<RuntimeDeploy> => deploy(input.localOrcadDir)
  const template = await readOrcadBunTemplate(input.target)
  if (!template || input.host.os !== 'linux') {
    return node()
  }
  const { bunVersion } = template
  const state = await readOrcadRuntimeFallbackState(input)
  if (!state || !mayRunOrcadOnBun(state, bunVersion)) {
    return node()
  }
  const bunDir = await materializeOrcadArtifact(input.target, {
    templateDir: template.templateDir,
    signal: input.signal
  })
  const [bun, nodeVersion] = await Promise.all([bunDir, input.localOrcadDir].map(slotVersion))
  const record = await readOrcadActivationRecord(input)
  const { active } = record
  if (active !== bun || !orcadRuntimePairOf(state, bun)) {
    const refusal = await installNodePartner(input, nodeVersion)
    if (refusal) {
      console.warn(`[orcad] ${input.conn.getTarget().label} stays on the Node server: ${refusal}`)
      return node()
    }
    // Fenced, so it cannot overwrite a failure another desktop is recording.
    const paired = await withReclaimableOrcadFence(
      input,
      () =>
        recordOrcadRuntimePair(input, { bun, node: nodeVersion, bunRuntime: bunVersion }, record),
      () => false
    )
    if (!paired) {
      return node()
    }
  }
  const deployed = await deploy(bunDir)
  const { result } = deployed
  if (result.outcome !== 'installed-not-activated') {
    return deployed
  }
  // An unanswered check says nothing about the build; the next connect asks again.
  if (!result.startCheckFailed || result.code === 'orcad_candidate_preflight_unanswered') {
    // The same Orca version already serves on Node, so there is no update to hold back.
    return active === nodeVersion ? node() : deployed
  }
  console.warn(
    `[orcad] Bun server ${bun} failed on ${input.conn.getTarget().label}: ${result.reason}`
  )
  await withReclaimableOrcadFence(
    input,
    () =>
      noteOrcadBunFailure(input, bun, { kind: 'conclusive', reason: result.reason }, warnUnsaved),
    () => null
  )
  return node()
}

/** Both directories were just verified by the artifact store, marker included. */
async function slotVersion(localOrcadDir: string): Promise<string> {
  return (await readFile(join(localOrcadDir, ORCAD_VERSION_FILENAME), 'utf8')).trim()
}

function warnUnsaved(error: unknown): void {
  console.warn('[orcad] Could not save the host runtime choice:', error)
}

/** Null once the Node build is installed and proved it loads on this host. */
async function installNodePartner(input: DeployInput, fullVersion: string): Promise<string | null> {
  const remoteInstallDir = computeRemoteInstallDir(
    ORCAD_INSTALL_MODEL,
    input.remoteHome,
    fullVersion
  )
  const cacheRoot =
    input.runtimeCacheRoot ?? join(getAppEnvironment().getPath('userData'), 'orcad-artifacts')
  try {
    await installOrcadBundle(
      { ...input, ...orcadNodeRuntimeInstallOptions(input.target, cacheRoot, input) },
      fullVersion,
      remoteInstallDir
    )
    await preflightInstalledOrcad({ ...input, remoteInstallDir, fullVersion })
    return null
  } catch (error) {
    input.signal?.throwIfAborted()
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return `its Node partner could not be installed or loaded: ${errorMessage(error)}`
  }
}

/** This build as the host has it: a Bun server whose Node partner is the bundled one is already current. */
export async function installedFormOfOrcad(
  context: OrcadRemoteContext<OrcadHostTarget>,
  record: OrcadActivationRecord,
  bundled: string | null
): Promise<string | null> {
  // Partners share an Orca version, so a host on another one needs no further read.
  if (
    !bundled ||
    !record.active ||
    record.active === bundled ||
    record.activeAppVersion !== getAppEnvironment().getVersion() ||
    context.host.os !== 'linux'
  ) {
    return bundled
  }
  const state = await readOrcadRuntimeFallbackState({ ...context, conn: context.connection })
  const pair = state && orcadRuntimePairOf(state, record.active)
  return pair?.node === bundled ? pair.bun : bundled
}
