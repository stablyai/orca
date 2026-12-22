import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ComputerBatchApprovedApp } from '#shared/computer/computer-batch-types'
import type { SecretStore } from '#shared/secure-storage/secret-store'

const ENVELOPE_PREFIX = 'orca-computer-batch-approvals:v1:'

/** Apps the user allowed step batches to control. Kept out of settings so no settings writer can add one. */
export type ComputerBatchApprovals = {
  list(): Promise<ComputerBatchApprovedApp[]>
  /**
   * Call only for an app the user just allowed in Orca's own prompt. One that cannot be saved holds at least
   * until Orca quits, and is written with the next change that can be saved: the user did allow it.
   * `commit` is asked once, right before the app becomes approved; false stores nothing, anywhere.
   */
  grant(app: ComputerBatchApprovedApp, commit?: () => boolean): Promise<boolean>
  /** Rejects, and keeps the app listed, when the saved list could not be replaced. */
  revoke(bundleId: string): Promise<void>
}

function isApprovedApp(value: unknown): value is ComputerBatchApprovedApp {
  return (
    typeof value === 'object' &&
    value !== null &&
    'bundleId' in value &&
    typeof value.bundleId === 'string' &&
    value.bundleId.length > 0 &&
    'name' in value &&
    typeof value.name === 'string'
  )
}

export function createComputerBatchApprovals(options: {
  filePath: string
  secrets: SecretStore
}): ComputerBatchApprovals {
  const { filePath, secrets } = options
  let apps: ComputerBatchApprovedApp[] | null = null
  let lastTurn: Promise<unknown> = Promise.resolve()

  // Why: a list sealed with anything weaker than the OS keychain could be written by an agent, so it is not kept on disk.
  const canSeal = (): boolean =>
    secrets.isEncryptionAvailable() &&
    secrets.describeSealing?.().kind === 'os-keychain' &&
    secrets.mockKeychain?.() !== true

  const load = async (): Promise<ComputerBatchApprovedApp[]> => {
    if (!canSeal()) {
      return []
    }
    try {
      const raw = await readFile(filePath, 'utf8')
      if (!raw.startsWith(ENVELOPE_PREFIX)) {
        return []
      }
      const sealed = Buffer.from(raw.slice(ENVELOPE_PREFIX.length), 'base64')
      const stored: unknown = JSON.parse(secrets.decryptString(sealed))
      return Array.isArray(stored) ? stored.filter(isApprovedApp) : []
    } catch {
      // Missing, edited or sealed by another key: the user is asked again.
      return []
    }
  }

  const persist = async (next: ComputerBatchApprovedApp[], removing: boolean): Promise<void> => {
    if (!canSeal()) {
      // Why: a list saved earlier would bring a removed app back once the keychain works again.
      if (removing) {
        await rm(filePath, { force: true })
      }
      return
    }
    const sealed = secrets.encryptString(JSON.stringify(next)).toString('base64')
    await mkdir(dirname(filePath), { recursive: true })
    const staged = `${filePath}.${process.pid}.tmp`
    await writeFile(staged, `${ENVELOPE_PREFIX}${sealed}`, { mode: 0o600 })
    await rename(staged, filePath)
  }

  // Why one turn at a time: a change reads the list, saves it and only then shows it, and two changes interleaved would undo one another.
  const inTurn = <T>(turn: () => Promise<T>): Promise<T> => {
    const done = lastTurn.then(turn)
    lastTurn = done.catch(() => {})
    return done
  }

  const change = (
    edit: (known: ComputerBatchApprovedApp[]) => ComputerBatchApprovedApp[],
    kind: 'grant' | 'revoke',
    commit: () => boolean = () => true
  ): Promise<boolean> =>
    inTurn(async () => {
      const next = edit((apps ??= await load()))
      // Why before anything is written: a refused change then has nothing to clean up, in memory or on disk.
      if (!commit()) {
        return false
      }
      if (kind === 'grant') {
        // An Allow holds from here; one that cannot be saved holds until Orca quits.
        apps = next
        await persist(next, false).catch(() => {})
        return true
      }
      // A removal that was not saved did not happen.
      await persist(next, true)
      apps = next
      return true
    })

  return {
    list: () => inTurn(async () => [...(apps ??= await load())]),
    grant: (app, commit) =>
      change(
        (known) => [
          ...known.filter((other) => other.bundleId !== app.bundleId),
          { bundleId: app.bundleId, name: app.name }
        ],
        'grant',
        commit
      ),
    revoke: async (bundleId) => {
      await change((known) => known.filter((other) => other.bundleId !== bundleId), 'revoke')
    }
  }
}
