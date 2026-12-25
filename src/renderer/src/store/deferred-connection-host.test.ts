import { expect, it, vi } from 'vitest'
import { createStore } from 'zustand'
import type { AppState } from './types'
import type { RowLessSource } from '@/runtime/hosts/selection/default-creation-host'
import { rowLessSourceTarget } from '@/runtime/hosts/selection/default-creation-host'
import { createJiraSlice } from './slices/jira/jira'
import { createLinearSlice } from './slices/linear/linear'

const sent = vi.hoisted((): Record<string, unknown> => ({}))

vi.mock('@/runtime/linear/runtime-linear-client', () => ({
  linearConnect: async (source: RowLessSource, apiKey: string) => {
    sent[apiKey] = rowLessSourceTarget(source)
    return { ok: false, error: 'refused' }
  }
}))
vi.mock('@/runtime/jira/runtime-jira-client', () => ({
  jiraConnect: async (source: RowLessSource, args: { apiToken: string }) => {
    sent[args.apiToken] = rowLessSourceTarget(source)
    return { ok: false, error: 'refused' }
  }
}))

it('sends a credential to the default host at submission, not the one at load time', async () => {
  const settingsFor = (activeRuntimeEnvironmentId: string | null) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host routing reads only this setting.
    ({ activeRuntimeEnvironmentId }) as AppState['settings']
  const store = createStore<AppState>()(
    (...args) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test calls only these slices' connect actions.
      ({
        ...createJiraSlice(...args),
        ...createLinearSlice(...args),
        settings: settingsFor(null)
      }) as AppState
  )

  const connecting = [
    store.getState().connectLinear('linear-key'),
    store
      .getState()
      .connectJira({ siteUrl: 'https://x.test', email: 'a@x.test', apiToken: 'jira-token' })
  ]
  store.setState({ settings: settingsFor('other-server') })
  await Promise.all(connecting)

  expect(sent).toEqual({ 'linear-key': { kind: 'local' }, 'jira-token': { kind: 'local' } })
})
