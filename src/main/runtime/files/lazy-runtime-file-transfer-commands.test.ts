import { describe, expect, it, vi } from 'vitest'
import type { RuntimeFileCommandHost } from './file-command-host'
import { LazyRuntimeTerminalArtifacts } from './lazy-runtime-file-transfer-commands'
import { RuntimeTerminalArtifacts } from '../terminal/artifacts/terminal-artifacts'

const failures = vi.hoisted(() => ({ remaining: 1 }))

vi.mock('../terminal/artifacts/terminal-artifacts', () => ({
  RuntimeTerminalArtifacts: class {
    constructor() {
      if (failures.remaining > 0) {
        failures.remaining -= 1
        throw new Error('chunk unavailable')
      }
    }
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loader only passes the host through to a mocked constructor.
const host = {} as unknown as RuntimeFileCommandHost

describe('LazyRuntimeTerminalArtifacts', () => {
  it('retries a failed load instead of caching the rejection', async () => {
    const artifacts = new LazyRuntimeTerminalArtifacts(host)

    await expect(artifacts.loadInstance()).rejects.toThrow('chunk unavailable')
    const loaded = await artifacts.loadInstance()
    expect(loaded).toBeInstanceOf(RuntimeTerminalArtifacts)
    await expect(artifacts.loadInstance()).resolves.toBe(loaded)
  })
})
