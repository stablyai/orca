import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type * as ChildProcessModule from 'node:child_process'
import type * as BunCompiledExecutable from '#shared/runtime/bun-compiled-executable'
import type * as DesktopBunAotRuntime from '#shared/runtime/desktop-bun-aot-runtime'

const mocks = vi.hoisted(() => ({
  fork: vi.fn(),
  spawn: vi.fn(),
  isBunAotExecutable: vi.fn(() => false),
  resolveReadyDesktopBunAotRuntimePath: vi.fn<() => string | null>(() => null),
  isScannerHeldOnNode: vi.fn(() => false)
}))

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof ChildProcessModule>()),
  fork: mocks.fork,
  spawn: mocks.spawn
}))

vi.mock('#shared/runtime/bun-compiled-executable', async (original) => ({
  ...(await original<typeof BunCompiledExecutable>()),
  isBunAotExecutable: mocks.isBunAotExecutable
}))

vi.mock('#shared/runtime/desktop-bun-aot-runtime', async (original) => ({
  ...(await original<typeof DesktopBunAotRuntime>()),
  resolveReadyDesktopBunAotRuntimePath: mocks.resolveReadyDesktopBunAotRuntimePath
}))

vi.mock('../../bun-runtime/bun-aot-scanner-slow-start', () => ({
  isScannerHeldOnNode: mocks.isScannerHeldOnNode
}))

import {
  canWakeAiVaultServiceInBackground,
  spawnAiVaultServiceProcess
} from './session-scanner-service-spawn'

function stubChild() {
  const child = Object.assign(new EventEmitter(), {
    pid: 42,
    kill: vi.fn(),
    send: vi.fn(),
    unref: vi.fn(),
    stderr: null
  })
  return child
}

describe('session scanner service spawn runtime selection', () => {
  const originalPlatform = process.platform
  const originalElectron = process.versions.electron

  beforeEach(() => {
    mocks.fork.mockReset().mockImplementation(() => stubChild())
    mocks.spawn.mockReset().mockImplementation(() => stubChild())
    mocks.isBunAotExecutable.mockReset().mockReturnValue(false)
    mocks.resolveReadyDesktopBunAotRuntimePath.mockReset().mockReturnValue('/opt/orca/orca-bun')
    mocks.isScannerHeldOnNode.mockReset().mockReturnValue(false)
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    Object.defineProperty(process.versions, 'electron', {
      value: originalElectron,
      configurable: true
    })
  })

  it('applies isScannerHeldOnNode to both background wake eligibility and desktop spawning', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    Object.defineProperty(process.versions, 'electron', { value: '45.0.0', configurable: true })

    expect(canWakeAiVaultServiceInBackground()).toBe(true)
    mocks.isScannerHeldOnNode.mockReturnValue(true)
    expect(canWakeAiVaultServiceInBackground()).toBe(false)

    spawnAiVaultServiceProcess()
    expect(mocks.fork).toHaveBeenCalledTimes(1)
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('keeps process.execPath when Orca itself runs as a Bun AOT executable even if held on Node', () => {
    mocks.isBunAotExecutable.mockReturnValue(true)
    mocks.isScannerHeldOnNode.mockReturnValue(true)

    spawnAiVaultServiceProcess()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(mocks.spawn.mock.calls[0]?.[0]).toBe(process.execPath)
    expect(mocks.fork).not.toHaveBeenCalled()
  })
})
