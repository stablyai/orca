import { dirname } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { closeSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'

export type RuntimeUpdateFenceStatus = {
  capability: 'runtime-update-admission-v1'
  headlessOnly: true
  operationId: string | null
  activeOperations: number
  drained: boolean
}

/** Durable, fail-closed admission; a reconnect or restart never releases an update. */
export class RuntimeUpdateAdmission {
  private active = 0
  private readonly context = new AsyncLocalStorage<{ active: boolean }>()
  private readonly drainedWaiters = new Set<() => void>()

  constructor(private readonly path: () => string) {}

  status(): RuntimeUpdateFenceStatus {
    let operationId: string | null = null
    try {
      operationId = readFileSync(this.path(), 'utf8').trim()
      this.validateOperationId(operationId)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    return {
      capability: 'runtime-update-admission-v1',
      headlessOnly: true,
      operationId,
      activeOperations: this.active,
      drained: this.active === 0
    }
  }

  async acquire(operationId: string): Promise<RuntimeUpdateFenceStatus> {
    if (process.platform === 'win32') {
      throw new Error('update_fence_unsupported')
    }
    this.validateOperationId(operationId)
    const held = this.status().operationId
    if (held && held !== operationId) {
      throw new Error('update_fence_owned')
    }
    if (!held) {
      const fd = openSync(this.path(), 'wx', 0o600)
      try {
        writeFileSync(fd, `${operationId}\n`)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      this.syncDirectory()
    }
    if (this.active) {
      await new Promise<void>((resolve, reject) => {
        const done = (): void => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          this.drainedWaiters.delete(done)
          reject(new Error('update_fence_drain_timeout'))
        }, 30_000)
        this.drainedWaiters.add(done)
      })
    }
    return this.status()
  }

  release(operationId: string): RuntimeUpdateFenceStatus {
    this.validateOperationId(operationId)
    const held = this.status().operationId
    if (!held) {
      return this.status()
    }
    if (held !== operationId) {
      throw new Error('update_fence_owned')
    }
    if (this.active) {
      throw new Error('update_fence_not_drained')
    }
    unlinkSync(this.path())
    this.syncDirectory()
    return this.status()
  }

  assertOpen(): void {
    if (this.status().operationId) {
      throw new Error('runtime_update_fenced')
    }
  }

  async run<T>(operation: () => T | Promise<T>): Promise<T> {
    if (!this.context.getStore()?.active) {
      this.assertOpen()
    }
    const scope = { active: true }
    this.active += 1
    try {
      return await this.context.run(scope, operation)
    } finally {
      scope.active = false
      this.active -= 1
      if (!this.active) {
        for (const done of this.drainedWaiters) {
          done()
        }
        this.drainedWaiters.clear()
      }
    }
  }

  private syncDirectory(): void {
    const fd = openSync(dirname(this.path()), 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  private validateOperationId(operationId: string): void {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(operationId)) {
      throw new Error('update_fence_invalid')
    }
  }
}
