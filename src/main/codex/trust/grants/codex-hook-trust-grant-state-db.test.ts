import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexManagedTrustGrantPlan } from './codex-managed-trust-grant-plan'

const mocks = vi.hoisted(() => ({
  syncStateDbRead: vi.fn(() => {
    throw new Error('the trust grant must not read the Codex state DB on the main thread')
  }),
  readPendingOffMain: vi.fn(),
  runSession: vi.fn()
}))

vi.mock('../../history/index/codex-state-db', () => ({
  readCodexStateDbBackfillPendingState: mocks.syncStateDbRead,
  readCodexStateDbBackfillStatus: mocks.syncStateDbRead
}))
vi.mock('../../history/index/codex-state-db-off-main', () => ({
  readCodexStateDbBackfillPendingStateOffMain: mocks.readPendingOffMain
}))
vi.mock('./codex-trust-grant-host', () => ({
  resolveCodexTrustGrantHost: async () => ({
    binaryStamp: null,
    buildRequest: (r: unknown) => r
  })
}))
vi.mock('./codex-managed-trust-grant-plan', () => ({
  buildExpectedEntries: () => [],
  findLedgerGrant: () => null
}))
vi.mock('./codex-trust-grant-telemetry', () => ({
  classifyCodexTrustGrantError: () => 'other',
  emitCodexTrustGrantTelemetry: () => undefined
}))

import { _internals, grantManagedCodexHookTrust } from './codex-hook-trust-grant'

const WSL_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex'
const plan: CodexManagedTrustGrantPlan = {
  runtimeHomePath: WSL_HOME,
  tomlPath: `${WSL_HOME}\\config.toml`,
  managedCommand: 'orca-hook',
  managedEntries: [
    {
      sourcePath: `${WSL_HOME}\\hooks.json`,
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0,
      command: 'orca-hook'
    }
  ],
  host: { kind: 'wsl', distro: 'Ubuntu', linuxRuntimeHome: '/home/me/.codex' }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  mocks.syncStateDbRead.mockClear()
  mocks.readPendingOffMain.mockReset()
  mocks.runSession.mockReset()
  _internals.setGrantSessionRunner(mocks.runSession)
  _internals.resetDiagnostics()
})

describe('grantManagedCodexHookTrust on a WSL runtime home', () => {
  it.each(['pending', 'unreadable'] as const)(
    'reads the backfill off the main thread and falls back while it is %s',
    async (state) => {
      mocks.readPendingOffMain.mockResolvedValue(state)
      const outcome = await grantManagedCodexHookTrust(plan)

      expect(mocks.readPendingOffMain).toHaveBeenCalledWith(WSL_HOME)
      expect(mocks.syncStateDbRead).not.toHaveBeenCalled()
      expect(mocks.runSession).not.toHaveBeenCalled()
      expect(outcome).toEqual({ lane: 'fallback', reason: 'retry-cached' })
    }
  )
})
