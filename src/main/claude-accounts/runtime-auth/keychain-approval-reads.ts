import {
  readKeychainPassword,
  waitForSharedKeychainRead
} from '../../macos-keychain/generic-password'

const APPROVAL_TIMEOUT_MS = 60_000

// After a Security framework write, `security` prompts on every read until "Always Allow" is answered while it still runs.
const approvalReads = new Map<string, Promise<string | null> | null>()

export function needsKeychainApproval(service: string): boolean {
  return approvalReads.has(service)
}

export function forgetKeychainApproval(service: string): void {
  approvalReads.delete(service)
}

/** A read that started earlier can hold the old login, so a new write or re-auth snapshot must not join it. */
export function detachKeychainApprovalRead(service: string): void {
  if (approvalReads.has(service)) {
    approvalReads.set(service, null)
  }
}

/** Starts one read that outlives its callers' timeouts; reads during `write` wait for it. */
export function startKeychainApprovalRead(
  service: string,
  account: string,
  write?: Promise<void>
): Promise<string | null> {
  const readItem = () => readKeychainPassword(service, account, APPROVAL_TIMEOUT_MS)
  const read = write ? write.then(readItem) : readItem()
  approvalReads.set(service, read)
  const release = (): void => {
    if (approvalReads.get(service) === read) {
      approvalReads.set(service, null)
    }
  }
  read.then(release, release)
  return read
}

export async function readClaudeKeychainPassword(
  service: string,
  account: string
): Promise<string | null> {
  if (!approvalReads.has(service)) {
    return readKeychainPassword(service, account)
  }
  return waitForSharedKeychainRead(
    approvalReads.get(service) ?? startKeychainApprovalRead(service, account)
  )
}
