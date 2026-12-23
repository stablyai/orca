import { expect, it, onTestFinished, vi } from 'vitest'
import {
  harness,
  ids
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { resolveHiddenProbeCwd } from '../../../lib/hidden-probe-cwd'
import {
  captureHostShellEnvironment,
  createStructuredAgentEnvironmentResolvers,
  structuredAgentBaseEnvironment
} from './structured-agent-shell-environment'

const shell = vi.hoisted((): { env: NodeJS.ProcessEnv } => ({ env: {} }))
vi.mock('../../../startup/shell-environment/login-shell-environment', () => ({
  loginShellEnvironmentRevision: () => 0,
  resolveLoginShellEnvironment: async () => shell.env
}))

it('drops the compatibility layer Windows applied to Orca.exe from a chat agent (#58145)', () => {
  const env = structuredAgentBaseEnvironment({
    shellEnv: {},
    policy: { inheritAll: false, names: [] },
    processEnv: { __COMPAT_LAYER: 'DetectorsAppHealth', PATH: 'C:\\Windows' },
    platform: 'win32'
  })

  expect(env.__COMPAT_LAYER).toBeUndefined()
})

it('names a Windows PATH saved as `path` the way chat launch lookups read it (#64437)', () => {
  const env = structuredAgentBaseEnvironment({
    shellEnv: { path: 'C:\\Users\\me\\scoop\\shims', USERPROFILE: 'C:\\Users\\me' },
    policy: { inheritAll: true, names: [] },
    platform: 'win32'
  })

  expect(env).toEqual({ PATH: 'C:\\Users\\me\\scoop\\shims', USERPROFILE: 'C:\\Users\\me' })
})

it('keeps the saved models and running listing when only per-shell variables change (#79092)', async () => {
  const { service, runs, hold, canonicalFingerprint } = harness('codex', {
    store: agentModelCatalogStore
  })
  onTestFinished(
    createStructuredAgentEnvironmentResolvers({ prewarm: false }).bindCatalogSources(['codex'])
  )
  const recapture = (env: NodeJS.ProcessEnv) =>
    captureHostShellEnvironment(async () => {
      shell.env = env
    })
  await recapture({ STARSHIP_SESSION_KEY: '1', OPENAI_API_KEY: 'key-a' })
  await service.read({ agent: 'codex', waitForListing: true })
  await service.demand({ agent: 'codex' })

  const release = hold(resolveHiddenProbeCwd())
  onTestFinished(release)
  const relisted = service.read({ agent: 'codex', relist: true, waitForListing: true })
  await vi.waitFor(() => expect(runs).toHaveLength(2))
  await recapture({ STARSHIP_SESSION_KEY: '2', OPENAI_API_KEY: 'key-a' })
  expect(agentModelCatalogStore.isListing(canonicalFingerprint)).toBe(true)
  expect(ids(service.snapshot({ agent: 'codex' }))).toEqual(['gpt-a', 'gpt-b', 'gpt-c'])

  release()
  expect(ids(await relisted)).toEqual(['gpt-a', 'gpt-b', 'gpt-c'])
  expect(runs).toHaveLength(2)

  await recapture({ STARSHIP_SESSION_KEY: '2', OPENAI_API_KEY: 'key-b' })
  expect(ids(service.snapshot({ agent: 'codex' }))).toBeNull()
})
