import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

const runtime = vi.hoisted((): { context: 'wsl' | 'host' } => ({ context: 'wsl' }))
// The workspace's own runtime; switching it is what the test does.
vi.mock('@/runtime/hosts/preflight/local-preflight-context', () => ({
  getLocalAgentPreflightContext: () => runtime.context
}))
vi.mock('@/runtime/hosts/preflight/local-preflight-context-key', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  localAgentInventoryContextKey: (context: string) => `ctx:${context}`
}))
import {
  AGENT_DETECTION_LOCAL_TARGET_KEY,
  parseAgentDetectionTargetKey,
  withLocalDetectionContext
} from './useAgentDetectionTarget'
import { readDetectedAgentsForTarget } from './agent-detection-target-inventory'

beforeEach(() => {
  runtime.context = 'wsl'
})
afterEach(() => {
  vi.restoreAllMocks()
})

// The shared list holds whichever local context detected last; a WSL workspace must not show it.
it("reads the workspace runtime's own agent list, not the last one any context wrote", () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked helpers read nothing else from state.
  const state = {
    detectedAgentIds: ['claude'],
    localDetectedAgentIdsByContext: { 'ctx:wsl': ['codex'], 'ctx:host': ['claude'] },
    remoteDetectedAgentIds: {},
    runtimeDetectedAgentIds: {}
  } as unknown as AppState
  const read = () =>
    readDetectedAgentsForTarget(
      state,
      parseAgentDetectionTargetKey(
        withLocalDetectionContext(AGENT_DETECTION_LOCAL_TARGET_KEY, state, 'repo::C:/w')
      )!
    )

  expect(read()).toEqual(['codex'])
  runtime.context = 'host'
  expect(read()).toEqual(['claude'])
})
