import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RuntimeUpdateAdmission } from './runtime-update-admission'
import {
  installRuntimeUpdateAdmission,
  requiresRuntimeUpdateAdmission
} from './runtime-update-admission-surface'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-update-admission-'))
  roots.push(root)
  const path = join(root, 'fence')
  return { path, admission: new RuntimeUpdateAdmission(() => path) }
}

describe.skipIf(process.platform === 'win32')('runtime update admission', () => {
  it('persists ownership across restart and rejects the wrong operation', async () => {
    const { admission, path } = fixture()
    await expect(admission.acquire('update-1')).resolves.toMatchObject({
      operationId: 'update-1',
      drained: true
    })
    const restarted = new RuntimeUpdateAdmission(() => path)
    await expect(restarted.run(() => 'spawn')).rejects.toThrow('runtime_update_fenced')
    await expect(restarted.acquire('update-1')).resolves.toMatchObject({ drained: true })
    await expect(restarted.acquire('other')).rejects.toThrow('update_fence_owned')
    expect(() => restarted.release('other')).toThrow('update_fence_owned')
    restarted.release('update-1')
    expect(restarted.release('update-1').operationId).toBeNull()
    await expect(restarted.run(() => 'spawn')).resolves.toBe('spawn')
  })

  it('latches before draining, permits admitted nested work and refuses early release', async () => {
    const { admission } = fixture()
    let finish!: () => void
    const blocker = new Promise<void>((resolve) => {
      finish = resolve
    })
    const active = admission.run(async () => {
      await blocker
      return admission.run(() => 'nested-commit')
    })
    const acquired = admission.acquire('update-1')
    expect(admission.status()).toMatchObject({
      operationId: 'update-1',
      activeOperations: 1,
      drained: false
    })
    await expect(admission.run(() => 'late-start')).rejects.toThrow('runtime_update_fenced')
    expect(() => admission.release('update-1')).toThrow('update_fence_not_drained')
    finish()
    await expect(active).resolves.toBe('nested-commit')
    await expect(acquired).resolves.toMatchObject({ drained: true, activeOperations: 0 })
  })

  it('drains detached nested work even after its admitted parent returns', async () => {
    const { admission } = fixture()
    let finish!: () => void
    let nested!: Promise<void>
    await admission.run(() => {
      nested = admission.run(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          })
      )
    })
    expect(admission.status().activeOperations).toBe(1)
    const acquired = admission.acquire('detached-nested')
    expect(admission.status().drained).toBe(false)
    finish()
    await nested
    await expect(acquired).resolves.toMatchObject({ activeOperations: 0, drained: true })
  })

  it('keeps admission closed after a drain timeout or disconnected acquirer', async () => {
    vi.useFakeTimers()
    const { admission } = fixture()
    let finish!: () => void
    const active = admission.run(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    const acquire = admission.acquire('update-timeout')
    const refusal = expect(acquire).rejects.toThrow('update_fence_drain_timeout')
    await vi.advanceTimersByTimeAsync(30_000)
    await refusal
    expect(admission.status().operationId).toBe('update-timeout')
    await expect(admission.run(() => 'duplicate')).rejects.toThrow('runtime_update_fenced')
    finish()
    await active
    admission.release('update-timeout')
    vi.useRealTimers()
  })

  it('fails closed on malformed persisted state and bad operation ids', async () => {
    const { admission, path } = fixture()
    await expect(admission.acquire('../invalid')).rejects.toThrow('update_fence_invalid')
    writeFileSync(path, 'not/a/valid-operation')
    await expect(admission.run(() => 'start')).rejects.toThrow('update_fence_invalid')
  })

  it('guards internal starts/topology while leaving existing terminal reads and input alone', async () => {
    const { admission } = fixture()
    const runtime = {
      createTerminal: vi.fn(async () => 'new'),
      moveMobileSessionTab: vi.fn(async () => 'move'),
      readTerminal: vi.fn(async () => 'existing'),
      writeTerminal: vi.fn(async () => true)
    }
    installRuntimeUpdateAdmission(runtime, admission)
    await admission.acquire('update-1')
    await expect(runtime.createTerminal()).rejects.toThrow('runtime_update_fenced')
    await expect(runtime.moveMobileSessionTab()).rejects.toThrow('runtime_update_fenced')
    expect(runtime.createTerminal).not.toHaveProperty('mock')
    await expect(runtime.readTerminal()).resolves.toBe('existing')
    await expect(runtime.writeTerminal()).resolves.toBe(true)
    expect(requiresRuntimeUpdateAdmission('orchestration.workerStart')).toBe(true)
    expect(requiresRuntimeUpdateAdmission('orchestration.check')).toBe(false)
    expect(requiresRuntimeUpdateAdmission('terminal.write')).toBe(false)
  })
})
