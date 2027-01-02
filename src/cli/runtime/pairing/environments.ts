import {
  addEnvironmentFromPairingCode as addEnvironmentFromPairingCodeInStore,
  addOrUpdateEnvironmentFromPairingCode as addOrUpdateEnvironmentFromPairingCodeInStore,
  removeEnvironment as removeEnvironmentFromStore,
  resolveEnvironment as resolveEnvironmentFromStore,
  resolveEnvironmentPairingOffer as resolveEnvironmentPairingOfferFromStore
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  RuntimeEnvironmentStoreError,
  type RuntimeEnvironmentStoreErrorCode
} from '../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { AddEnvironmentOutcome } from '../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import type {
  KnownRuntimeEnvironment,
  PublicKnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { RuntimeClientError } from '../connection/types'

export type EnvironmentAddResult = {
  environment: PublicKnownRuntimeEnvironment
  /** The code was for a saved server, whose pairing it replaced in place. */
  updatedExisting?: true
  /** Saved without the server's answer: it could not be reached, or could not check the code. */
  unconfirmed?: true
}

export type EnvironmentRemoveResult = {
  removed: PublicKnownRuntimeEnvironment
  /** Absent when Orca was not running or is too old to count them. */
  discardedUnsavedFiles?: number
}

export async function addEnvironmentFromPairingCode(
  userDataPath: string,
  args: { name: string; pairingCode: string; now?: number }
): Promise<KnownRuntimeEnvironment> {
  return await translateStoreError(
    async () => await addEnvironmentFromPairingCodeInStore(userDataPath, args)
  )
}

/** Only for a code the host just accepted: a saved server with its key is re-paired in place. */
export async function addOrUpdateEnvironmentFromPairingCode(
  userDataPath: string,
  args: { name: string; pairingCode: string; runtimeId: string; hostPlatform?: NodeJS.Platform }
): Promise<AddEnvironmentOutcome> {
  return await translateStoreError(
    async () => await addOrUpdateEnvironmentFromPairingCodeInStore(userDataPath, args)
  )
}

export async function removeEnvironment(
  userDataPath: string,
  selector: string
): Promise<KnownRuntimeEnvironment> {
  return await translateStoreError(
    async () => await removeEnvironmentFromStore(userDataPath, selector)
  )
}

export async function resolveEnvironment(
  userDataPath: string,
  selector: string
): Promise<KnownRuntimeEnvironment> {
  return await translateStoreError(
    async () => await resolveEnvironmentFromStore(userDataPath, selector)
  )
}

export async function resolveEnvironmentPairingOffer(
  userDataPath: string,
  selector: string
): Promise<PairingOffer> {
  return await translateStoreError(
    async () => await resolveEnvironmentPairingOfferFromStore(userDataPath, selector)
  )
}

async function translateStoreError<TResult>(fn: () => Promise<TResult>): Promise<TResult> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof RuntimeEnvironmentStoreError) {
      const failure = error.pairingFailure
      // The store's copy points to desktop Settings, which a headless client doesn't have.
      const message =
        failure?.errorCode === 'alreadyPairedAddAgain'
          ? `This server is already paired as "${failure.errorParams?.name ?? ''}". Orca couldn't confirm this pairing code with that server, so the saved pairing was kept. Run \`orca environment add\` again once the server is reachable to update it.`
          : error.message
      throw new RuntimeClientError(toRuntimeClientErrorCode(error.code), message)
    }
    throw error
  }
}

function toRuntimeClientErrorCode(
  code: RuntimeEnvironmentStoreErrorCode
): 'invalid_argument' | 'runtime_error' {
  return code
}
