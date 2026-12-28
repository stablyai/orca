import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ORCAD_VERSION_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  mayMoveOrcadToBun,
  orcadRuntimePairOf
} from '../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import { readOrcadBunTemplate } from '../../orcad/artifact-slots/orcad-bun-template'
import {
  findBunLinuxServer,
  type PackedOrcadSlot
} from '../../orcad/bun-linux-server/bun-linux-server-delivery'
import { isBunLinuxServerTarget } from '../../orcad/bun-linux-server/bun-linux-server-target'
import { linuxServerSelection } from '../../bun-runtime/linux-server-selection'
import { canPairBunServer, readBunServerHostVerdict } from '../host-state/bun-server-host-support'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { readOrcadRuntimeFallbackState } from '../activation/orcad-runtime-fallback-store'
import type { OrcadHostTarget } from '../install/orcad-host-transport'
import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import type { OrcadRemoteExecTarget } from '../install/orcad-remote-runtime-control'
import {
  ORCAD_INSTALL_MODEL,
  ORCAD_STANDALONE_INSTALL_MODEL
} from '../install/remote-install-model'
import {
  computeRemoteInstallDir,
  isRemoteInstallComplete
} from '../install/remote-versioned-install'

export type OrcadBunOffer = {
  version: string
  bunVersion: string
  localOrcadDir: string
  /** A downloaded build. It is only started where it was installed in the background beforehand. */
  packed?: PackedOrcadSlot
}

/** The directory was just verified by its store, marker included. */
export async function slotVersion(localOrcadDir: string): Promise<string> {
  return (await readFile(join(localOrcadDir, ORCAD_VERSION_FILENAME), 'utf8')).trim()
}

export async function readOrcadBunOffer(
  target: NodeRuntimeTarget,
  signal?: AbortSignal
): Promise<OrcadBunOffer | null> {
  const selection = linuxServerSelection(target)
  if (selection === 'leave') {
    return null
  }
  const template = await readOrcadBunTemplate(target)
  if (template) {
    const localOrcadDir = await materializeOrcadArtifact(target, {
      templateDir: template.templateDir,
      signal
    })
    return {
      version: await slotVersion(localOrcadDir),
      bunVersion: template.bunVersion,
      localOrcadDir
    }
  }
  const downloaded =
    selection === 'on' && isBunLinuxServerTarget(target) ? await findBunLinuxServer(target) : null
  return (
    downloaded && {
      version: downloaded.version,
      bunVersion: downloaded.bunVersion,
      localOrcadDir: downloaded.slotDir,
      packed: downloaded.packed
    }
  )
}

export function isBunSlotInstalled(
  target: OrcadRemoteExecTarget & { remoteHome: string },
  serverTarget: NodeRuntimeTarget,
  version: string
): Promise<boolean> {
  return isRemoteInstallComplete(
    target.conn,
    {
      ...ORCAD_STANDALONE_INSTALL_MODEL,
      requiredArtifacts: (host) =>
        ORCAD_STANDALONE_INSTALL_MODEL.requiredArtifacts(host, serverTarget)
    },
    computeRemoteInstallDir(ORCAD_INSTALL_MODEL, target.remoteHome, version),
    target.host,
    { signal: target.signal, checkGcClaim: true }
  )
}

type OrcadConnectChoice = {
  version: string | null
  /** Both servers use one terminal daemon, so open terminals are no reason to wait. */
  switchesRuntime: boolean
  leavesBun?: string
}

/** What a connect runs in place of `installed`, the build that is already right for this app version. */
export async function orcadForConnect(
  context: OrcadRemoteContext<OrcadHostTarget>,
  record: OrcadActivationRecord,
  bundled: string | null,
  installed: string | null
): Promise<OrcadConnectChoice> {
  const keep = { version: installed, switchesRuntime: false }
  let selection = linuxServerSelection(context.serverTarget)
  if (selection === 'off' || !bundled || !canPairBunServer(context.host)) {
    return keep
  }
  if (selection === 'on') {
    const verdict = await readBunServerHostVerdict(context.connection, context.serverTarget)
    if (verdict === 'unknown') {
      return keep
    }
    if (verdict === 'untested') {
      selection = 'leave'
    }
  }
  const target = { ...context, conn: context.connection }
  if (selection === 'leave') {
    // A Bun server that must go does not wait for its terminals to end; their Node daemon keeps them.
    const state = record.active === bundled ? null : await readOrcadRuntimeFallbackState(target)
    const leavesBun = (state && orcadRuntimePairOf(state, record.active)?.bun) ?? undefined
    return { version: bundled, switchesRuntime: leavesBun !== undefined, leavesBun }
  }
  // A new app version always lands on Node first, so a connect never waits for the Bun server.
  const offer = record.active === bundled ? await readOrcadBunOffer(context.serverTarget) : null
  if (!offer?.packed || !(await isBunSlotInstalled(target, context.serverTarget, offer.version))) {
    return keep
  }
  const state = await readOrcadRuntimeFallbackState(target)
  // The daemon is this Node server's own, so open terminals do not end up on a mixed pair.
  return state && mayMoveOrcadToBun(state, { bun: offer.version, bunRuntime: offer.bunVersion })
    ? { version: offer.version, switchesRuntime: true }
    : keep
}
