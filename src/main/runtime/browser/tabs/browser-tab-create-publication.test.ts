import { expect, it } from 'vitest'
import { runWithActiveRpcCaller } from '../../rpc/callers/active-call'
import {
  publishSwitchedBrowserSessionTab,
  type BrowserSessionTabSelectionOptions
} from './browser-tab-create-publication'

type PublicationHost = Parameters<typeof publishSwitchedBrowserSessionTab>[0]

const CLI = { kind: 'local-cli' } as const

function harness() {
  const marked: BrowserSessionTabSelectionOptions[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a focused switch reads only markHeadlessBrowserSessionTabActive.
  const host = {
    getAgentBrowserBridge: () => null,
    getRuntimeBrowserPageRegistry: () => ({ yieldSelection: () => {}, getPage: () => undefined }),
    markHeadlessBrowserSessionTabActive: async (
      _worktreeId: string | undefined,
      _browserPageId: string,
      options: BrowserSessionTabSelectionOptions
    ) => {
      marked.push(options)
    }
  } as unknown as PublicationHost
  return { host, marked }
}

it('steers every screen when the CLI focuses a switched tab', async () => {
  const { host, marked } = harness()
  await runWithActiveRpcCaller(CLI, () =>
    publishSwitchedBrowserSessionTab(host, {
      placementKind: 'client',
      browserPageId: 'page-1',
      worktreeId: 'w1',
      focus: true
    })
  )
  expect(marked).toEqual([{ focusesHost: true, caller: { navigation: 'all' } }])
})

it('moves only this window when a plugin focuses a switched tab', async () => {
  const { host, marked } = harness()
  await runWithActiveRpcCaller(
    CLI,
    () =>
      publishSwitchedBrowserSessionTab(host, {
        placementKind: 'client',
        browserPageId: 'page-1',
        worktreeId: 'w1',
        focus: true
      }),
    undefined,
    undefined,
    false,
    undefined,
    true
  )
  expect(marked).toEqual([{ focusesHost: true }])
})
