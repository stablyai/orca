import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class QoderManagedConfigPath {
  private readonly rootOverride: string | null

  constructor(rootOverride?: string) {
    this.rootOverride = rootOverride ? resolve(rootOverride) : null
  }

  getRoot(): string {
    return this.rootOverride ?? resolve(getAppEnvironment().getPath('userData'), 'qoder-accounts')
  }

  createForAccount(accountId: string): string {
    if (!UUID_PATTERN.test(accountId)) {
      throw new Error('Invalid Qoder managed account id.')
    }
    const root = this.getRoot()
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const dir = join(root, accountId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return this.assertOwned(dir, accountId)
  }

  assertOwned(candidatePath: string, expectedAccountId: string): string {
    if (!UUID_PATTERN.test(expectedAccountId)) {
      throw new Error('Invalid Qoder managed account id.')
    }
    const root = this.getRoot()
    const resolved = resolve(candidatePath)
    if (basename(resolved).toLowerCase() !== expectedAccountId.toLowerCase()) {
      throw new Error('Qoder managed config directory does not match its account id.')
    }
    if (existsSync(root) && lstatSync(root).isSymbolicLink()) {
      throw new Error('Qoder accounts root cannot be a symbolic link.')
    }
    if (existsSync(resolved)) {
      if (lstatSync(resolved).isSymbolicLink()) {
        throw new Error('Qoder managed config directory cannot be a symbolic link.')
      }
      const realRoot = realpathSync(root)
      const realTarget = realpathSync(resolved)
      if (!realTarget.startsWith(`${realRoot}${sep}`)) {
        throw new Error('Qoder managed config directory is outside Orca storage.')
      }
      return realTarget
    }
    const expected = resolve(root, expectedAccountId)
    if (resolved !== expected) {
      throw new Error('Qoder managed config directory is outside Orca storage.')
    }
    return resolved
  }

  safeRemove(candidatePath: string, expectedAccountId: string): void {
    const owned = this.assertOwned(candidatePath, expectedAccountId)
    if (existsSync(owned)) {
      rmSync(owned, { recursive: true, force: true })
    }
  }
}
