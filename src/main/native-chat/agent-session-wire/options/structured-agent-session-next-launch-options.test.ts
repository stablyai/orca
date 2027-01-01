import { expect, it } from 'vitest'
import { codexProviderHandleLink } from '../../../codex/structured/acquisition/codex-structured-owner-identity'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { computeNextLaunchOptions } from './structured-agent-session-next-launch-options'

const AZURE = 'codex-provider:azure/gpt-deployment'
const AZURE_MINI = 'codex-provider:azure/gpt-mini'
const definition = { restingOptions: { acceptsKey: () => true } }

// Codex refuses every turn whose model names a provider its thread did not open on.
it.each([
  ['a Home Chat', {}],
  ['a group seat', { editedKeys: ['model'] }]
])('leaves %s on its model provider once its Codex thread has started', (_name, edit) => {
  const waiting = agentSessionRecordFixture({
    sessionId: 'session-1',
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/homes/a' },
    options: { model: 'gpt-5.4' }
  })
  const link = codexProviderHandleLink({
    threadId: 'thread-1',
    fence: 1,
    resumed: false,
    observedAt: 1
  })
  const started = { ...waiting, providerHandleChain: [link] }
  const next = (record: typeof waiting, model: string) =>
    computeNextLaunchOptions(record, definition, { options: { model }, ...edit })?.nextOptions

  expect(next(started, AZURE)).toBeUndefined()
  expect(next({ ...started, options: { model: AZURE } }, 'gpt-5.4')).toBeUndefined()
  expect(next(started, 'gpt-5')).toEqual({ model: 'gpt-5' })
  expect(next({ ...started, options: { model: AZURE } }, AZURE_MINI)).toEqual({ model: AZURE_MINI })
  expect(next(waiting, AZURE)).toEqual({ model: AZURE })
})
