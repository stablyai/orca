import { randomUUID } from 'node:crypto'
import { open, readFile, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { compareVersions } from '../releases/updater-fallback'

const stableVersion = z.lazy(() => z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/))
const digest = z.lazy(() => z.string().regex(/^[a-f0-9]{64}$/))
const journalSchema = z.lazy(() =>
  z.object({
    id: z.string().uuid(),
    version: stableVersion,
    desktopFrom: stableVersion,
    serverFrom: stableVersion,
    sha256: digest
  })
)
const receiptSchema = z.lazy(() =>
  z.object({
    target: z.literal('HW-work'),
    deploymentId: z.string().uuid(),
    version: stableVersion,
    sha256: digest,
    activeVersion: stableVersion,
    staged: z.boolean().optional(),
    healthy: z.literal(true),
    prepared: z.boolean().optional(),
    oldServiceExited: z.boolean().optional(),
    restartBlockHeldThroughVerification: z.boolean().optional(),
    workPreserved: z.boolean().optional(),
    unchanged: z.boolean().optional()
  })
)

type Journal = z.infer<typeof journalSchema>
type Operation = 'prepare' | 'activate' | 'verify' | 'supports'
type Invoke = (operation: Operation, args: string[]) => Promise<unknown>

function verifiedCutover(receipt: z.infer<typeof receiptSchema>, attempt: Journal): boolean {
  return (
    receipt.activeVersion === attempt.version &&
    (attempt.serverFrom === attempt.version ||
      (receipt.oldServiceExited === true &&
        receipt.restartBlockHeldThroughVerification === true &&
        receipt.workPreserved === true))
  )
}

export class HwWorkCoordinatedUpdate {
  constructor(
    private readonly journalPath: string,
    private readonly invoke: Invoke
  ) {}

  static fromProgram(userDataPath: string, program: string): HwWorkCoordinatedUpdate {
    return new HwWorkCoordinatedUpdate(
      join(userDataPath, 'hw-work-update.json'),
      async (operation, args) => {
        if (!isAbsolute(program)) {
          throw new Error('HW-work updater must be configured as an absolute program path')
        }
        const result = await runProcess({
          program,
          args: [operation, 'HW-work', ...args],
          timeoutMs: 10 * 60_000,
          maxOutputBytes: 16 * 1024,
          killOnOutputLimit: true,
          terminationBarrier: true
        })
        if (result.code !== 0 || result.timedOut || result.outputTruncated) {
          throw new Error(`HW-work ${operation} did not complete`)
        }
        return JSON.parse(result.stdout)
      }
    )
  }

  async allowDesktopInstall(fromVersion: string, version: string): Promise<void> {
    if (compareVersions(version, fromVersion) <= 0) {
      throw new Error('Desktop already runs this release or a newer one')
    }
    await this.align(fromVersion, version)
  }

  async alignRunningDesktop(version: string): Promise<void> {
    await this.align(version, version)
    await this.reconcile(version)
  }

  async supports(version: string): Promise<boolean> {
    stableVersion.parse(version)
    const id = randomUUID()
    const result = z
      .object({
        target: z.literal('HW-work'),
        deploymentId: z.literal(id),
        version: z.literal(version),
        available: z.boolean()
      })
      .parse(await this.invoke('supports', [id, version]))
    return result.available
  }

  private async align(fromVersion: string, version: string): Promise<void> {
    stableVersion.parse(version)
    stableVersion.parse(fromVersion)
    const pending = await this.readJournal()
    if (pending) {
      const actual = await this.check('verify', pending)
      if (verifiedCutover(actual, pending)) {
        if (
          pending.version === version &&
          (pending.desktopFrom === fromVersion || fromVersion === version)
        ) {
          return
        }
        throw new Error(`Finish the interrupted HW-work update to ${pending.version} first`)
      }
      if (actual.prepared && actual.activeVersion === pending.serverFrom) {
        if (pending.version !== version || pending.desktopFrom !== fromVersion) {
          throw new Error(`Finish the prepared HW-work update to ${pending.version} first`)
        }
        await this.activateAndVerify(pending)
        return
      }
      if (!actual.unchanged || actual.activeVersion !== pending.serverFrom) {
        throw new Error('HW-work has not resolved the interrupted update')
      }
      await unlink(this.journalPath)
    }

    const id = randomUUID()
    const staged = this.parseReceipt(await this.invoke('prepare', [id, version]), id, version)
    if (!staged.staged || compareVersions(staged.activeVersion, version) > 0) {
      throw new Error('HW-work is not prepared for the same release')
    }
    const attempt = {
      id,
      version,
      desktopFrom: fromVersion,
      serverFrom: staged.activeVersion,
      sha256: staged.sha256
    }
    await this.recordAttempt(attempt)
    await this.activateAndVerify(attempt)
  }

  private async activateAndVerify(attempt: Journal): Promise<void> {
    if (attempt.serverFrom !== attempt.version) {
      const activated = await this.check('activate', attempt)
      if (!verifiedCutover(activated, attempt)) {
        throw new Error('HW-work did not prove a safe update')
      }
    }
    if (!verifiedCutover(await this.check('verify', attempt), attempt)) {
      throw new Error('HW-work did not start the expected release')
    }
  }

  async reconcile(desktopVersion: string): Promise<void> {
    const pending = await this.readJournal()
    if (!pending) {
      return
    }
    const actual = await this.check('verify', pending)
    if (verifiedCutover(actual, pending) && desktopVersion === pending.version) {
      await unlink(this.journalPath)
      return
    }
    if (
      actual.unchanged &&
      actual.activeVersion === pending.serverFrom &&
      desktopVersion === pending.desktopFrom
    ) {
      await unlink(this.journalPath)
      return
    }
    throw new Error('The desktop and HW-work update is incomplete')
  }

  async pendingDesktopVersion(desktopVersion: string): Promise<string | null> {
    const attempt = await this.readJournal()
    if (!attempt || attempt.desktopFrom !== desktopVersion || attempt.version === desktopVersion) {
      return null
    }
    const actual = await this.check('verify', attempt)
    if (actual.unchanged && actual.activeVersion === attempt.serverFrom) {
      return null
    }
    if (
      verifiedCutover(actual, attempt) ||
      (actual.prepared && actual.activeVersion === attempt.serverFrom)
    ) {
      return attempt.version
    }
    throw new Error('HW-work has not resolved the interrupted update')
  }

  private async check(operation: 'activate' | 'verify', attempt: Journal) {
    const { id, version, sha256, serverFrom } = attempt
    const output = await this.invoke(operation, [id, version, sha256, serverFrom])
    const receipt = this.parseReceipt(output, id, version)
    if (receipt.sha256 !== sha256) {
      throw new Error('HW-work reported a different package digest')
    }
    return receipt
  }

  private parseReceipt(output: unknown, id: string, version: string) {
    const receipt = receiptSchema.parse(output)
    if (receipt.deploymentId !== id || receipt.version !== version) {
      throw new Error('HW-work did not confirm the requested update')
    }
    return receipt
  }

  private async readJournal(): Promise<Journal | null> {
    try {
      return journalSchema.parse(JSON.parse(await readFile(this.journalPath, 'utf8')))
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    }
  }

  private async recordAttempt(attempt: Journal): Promise<void> {
    const file = await open(this.journalPath, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(attempt))
      await file.sync()
    } finally {
      await file.close()
    }
  }
}
