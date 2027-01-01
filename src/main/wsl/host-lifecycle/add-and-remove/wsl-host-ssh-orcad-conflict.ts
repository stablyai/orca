/** Refuse WSL Add if a known paired server shares the distro orcad's public E2EE key; otherwise one install gets two desktop owners. Other desktops and data dirs outside ~/.orca are unobservable; deploy admission still guards them. */
import { errorMessage } from '#shared/errors/error-message'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { E2EE_KEYPAIR_FILENAME } from '#shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslSharedServerKind } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslHostAddRefusalCode } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import {
  getOrcadSshDeployment,
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import { execCommand } from '../../../ssh/remote-exec/remote-exec-command'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'
import { wslHostAddRefusal } from './wsl-host-add-admission'
import {
  wslHostFailureReason,
  wslHostFailureDetails
} from '../setup-failures/wsl-host-failure-reason'
import {
  wslHostAddNotStartedRefusal,
  type wslHostAddCommandRefusal
} from './wsl-host-first-connect'
import { noteWslHostSetupError } from '../setup-failures/wsl-host-setup-failures'

/** Keeps only the `publicKeyB64` value of an orcad key file on stdin; pipe into `head -n 1`. */
export const ORCAD_PUBLIC_KEY_SED = `sed -n 's/.*"publicKeyB64"[[:space:]]*:[[:space:]]*"\\([A-Za-z0-9+/=]*\\)".*/\\1/p'`

/** `home`'s orcad public key; the private key never leaves the distro. */
export function orcadPublicKeyCommand(home: string): string {
  // The redirect feeds sed, never head: head would print the file's raw first line.
  return `${ORCAD_PUBLIC_KEY_SED} < "${home}/.orca/${E2EE_KEYPAIR_FILENAME}" 2>/dev/null | head -n 1`
}

const READ_PUBLIC_KEY = orcadPublicKeyCommand('$HOME')

export async function readWslDistroOrcadPublicKey(
  transport: OrcadHostTransport,
  signal?: AbortSignal
): Promise<string | null> {
  const key = (await execCommand(transport, READ_PUBLIC_KEY, { signal, readOnly: true })).trim()
  return /^[A-Za-z0-9+/]+={0,2}$/.test(key) ? key : null
}

/** A non-WSL server this desktop pairs with that is the distro's own orcad, if any. */
export function findServerSharingWslOrcad(
  environments: readonly KnownRuntimeEnvironment[],
  distroPublicKeyB64: string | null
): KnownRuntimeEnvironment | null {
  if (!distroPublicKeyB64) {
    return null
  }
  return (
    environments.find(
      (environment) =>
        environment.orcadDeployment?.kind !== 'wsl' &&
        getPreferredPairingOffer(environment).publicKeyB64 === distroPublicKeyB64
    ) ?? null
  )
}

const REFUSAL_CODE: Record<WslSharedServerKind, WslHostAddRefusalCode> = {
  ssh_managed: 'serverManagedOverSsh',
  paired_link: 'serverPairedByLink',
  other: 'serverSavedHere'
}

function sharedServerKind(environment: KnownRuntimeEnvironment): WslSharedServerKind {
  if (getOrcadSshDeployment(environment)) {
    return 'ssh_managed'
  }
  return environment.source === 'ephemeral-vm' ? 'other' : 'paired_link'
}

/** As Settings lists it: a server managed over SSH goes by its SSH host's name there. */
function listedServerName(environment: KnownRuntimeEnvironment): string {
  const targetId = getOrcadSshDeployment(environment)?.sshTargetId
  const targets = targetId ? getSshTargetRegistryStore()?.listTargets() : undefined
  return targets?.find(({ id }) => id === targetId)?.label ?? environment.name
}

/** The shared-server refusal for adding `distro`, or null when no paired server shares its orcad. */
export async function wslHostSshManagedRefusal(
  distro: string,
  userDataPath: string,
  readPublicKey: (distro: string) => Promise<string | null>,
  commandRefusal: typeof wslHostAddCommandRefusal = async () => null
): Promise<Extract<WslHostAddResult, { ok: false }> | null> {
  try {
    const sharing = findServerSharingWslOrcad(
      // A conflict check before an add: a crash-zeroed list (#18766) must read as empty here.
      await listEnvironments(userDataPath, { recoverBlankStore: true }),
      await readPublicKey(distro)
    )
    if (!sharing) {
      return null
    }
    const sharedServer = sharedServerKind(sharing)
    const params = { distro, server: listedServerName(sharing) }
    return {
      ...wslHostAddRefusal('ssh-managed', REFUSAL_CODE[sharedServer], params),
      sharedServer
    }
  } catch (error) {
    void noteWslHostSetupError(distro, error, { adding: true })
    const refusal =
      wslHostAddNotStartedRefusal(error, distro) ?? (await commandRefusal(error, distro))
    if (refusal) {
      return refusal.failureDetail ? { ...refusal, failedStep: 'key_read' } : refusal
    }
    return {
      ok: false,
      kind: 'failed',
      message: errorMessage(error),
      failureReason: wslHostFailureReason(error),
      failedStep: 'key_read',
      ...wslHostFailureDetails(error)
    }
  }
}
