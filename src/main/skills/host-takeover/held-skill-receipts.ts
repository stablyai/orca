// Receipts of skills installed into a WSL distro from Windows, which the distro's own host may take over.
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import type { SkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { recoverSkillInstallTransaction } from '../install/skill-install-recovery'
import { recoverSkillRemovalTransaction } from '../managed-remove/skill-remove-recovery'
import { historicalSuccessfulProviderRoots } from '../provider-placement/skill-install-historical-provider-roots'
import { recoverSkillPlacementTransaction } from '../provider-placement/skill-placement-transaction'
import {
  acquireSkillInstallLock,
  skillInstallLockPath
} from '../transaction-state/skill-install-lock'
import {
  HANDOVER_RECEIPT_VERSION,
  parseStoredSkillReceipt,
  removeSkillInstallReceipt,
  skillInstallReceiptPath,
  writeSkillInstallReceipt,
  writeSkillStateFile,
  type SkillInstallReceiptV1
} from '../transaction-state/skill-install-provenance'

/** `operationId`: the host install it is being handed over to. While set, nothing deletes the files. */
export type HeldSkillReceipt = {
  name: string
  distro: string
  receipt: SkillInstallReceiptV1
  operationId?: string
}

function parseHeld(value: unknown): HeldSkillReceipt | null {
  const stored = parseStoredSkillReceipt(value)
  if (stored?.receipt.scope !== 'global' || !stored.receipt.wslDistro) {
    return null
  }
  const { receipt, handoverOperationId } = stored
  return {
    name: basename(receipt.canonicalPath.replaceAll('\\', '/')),
    distro: stored.receipt.wslDistro,
    receipt,
    ...(handoverOperationId ? { operationId: handoverOperationId } : {})
  }
}

async function readHeldFile(path: string): Promise<HeldSkillReceipt | null> {
  return readFile(path, 'utf8')
    .then((text) => parseHeld(JSON.parse(text)))
    .catch(() => null)
}

export async function readHeldSkillReceipts(stateDirectory: string): Promise<HeldSkillReceipt[]> {
  const directory = join(stateDirectory, 'receipts')
  const names = await readdir(directory).catch(() => [])
  const held = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .slice(0, 2048)
      .map((name) => readHeldFile(join(directory, name)))
  )
  return held.filter((entry) => entry !== null)
}

/** Runs `change` under the install lock, only while the receipt is still the one the caller saw. */
async function changeHeld(
  stateDirectory: string,
  seen: HeldSkillReceipt,
  change: (path: string) => Promise<void>
): Promise<void> {
  const path = seen.receipt.canonicalPath
  const releaseLock = await acquireSkillInstallLock({
    path: skillInstallLockPath(stateDirectory, path)
  })
  try {
    const current = await readHeldFile(skillInstallReceiptPath(stateDirectory, path))
    if (
      current?.receipt.installedAt === seen.receipt.installedAt &&
      current.operationId === seen.operationId
    ) {
      await change(path)
    }
  } finally {
    await releaseLock()
  }
}

/** Interrupted Windows work on the skill is finished first: its replay would touch the host's files. */
export async function markSkillReceiptForHost(
  stateDirectory: string,
  seen: HeldSkillReceipt,
  operationId: string,
  filesystem: SkillInstallFilesystem = new WslSkillInstallFilesystem(seen.distro, [
    dirname(seen.receipt.canonicalPath)
  ])
): Promise<void> {
  await changeHeld(stateDirectory, seen, async (path) => {
    filesystem.authorizeRoots?.(historicalSuccessfulProviderRoots(seen.receipt))
    await recoverSkillRemovalTransaction(stateDirectory, path, filesystem)
    await recoverSkillInstallTransaction(stateDirectory, path, filesystem)
    await recoverSkillPlacementTransaction(stateDirectory, path, filesystem)
    const receiptPath = skillInstallReceiptPath(stateDirectory, path)
    const settled = await readHeldFile(receiptPath)
    if (settled) {
      await writeSkillStateFile(receiptPath, {
        ...settled.receipt,
        schemaVersion: HANDOVER_RECEIPT_VERSION,
        handoverOperationId: operationId
      })
    }
  })
}

export function unmarkSkillReceipt(stateDirectory: string, seen: HeldSkillReceipt): Promise<void> {
  return changeHeld(stateDirectory, seen, () =>
    writeSkillInstallReceipt(stateDirectory, seen.receipt)
  )
}

/** Forgets the receipt; the files stay with the host. */
export function dropSkillReceipt(stateDirectory: string, seen: HeldSkillReceipt): Promise<void> {
  return changeHeld(stateDirectory, seen, (path) => removeSkillInstallReceipt(stateDirectory, path))
}
