import { expect, it, vi } from 'vitest'
import type { BrowserPasswordAgentLoginInput } from '../../../browser-passwords/browser-password-agent-login'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { RuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { RuntimeBrowserPasswordLogin } from './browser-password-login'

const mocks = vi.hoisted(() => ({
  login: vi.fn(async (input: BrowserPasswordAgentLoginInput) => {
    const filled = await input.inPageTurn(async () => 'filled' as const)
    return { status: filled, entryId: 'e1' }
  })
}))
vi.mock('../../../browser-passwords/browser-password-agent-login', () => ({
  loginWithBrowserPasswordForAgent: mocks.login
}))

it("fills in the page's command turn, on the page the login names", async () => {
  const steps: string[] = []
  const bridge = {
    holdsPageNetworkState: () => false,
    runInPageTurn: vi.fn(
      async (_worktreeId: unknown, _pageId: unknown, work: () => Promise<unknown>) => {
        steps.push('turn')
        return work()
      }
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the login asks the registry only whether the page is server-hosted.
  const registry = { getPage: () => undefined } as unknown as RuntimeBrowserPageRegistry
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the login reads only the guest's id.
  const guest = { id: 41 } as unknown as Electron.WebContents
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the login calls only these two bridge methods.
  const agentBridge = bridge as unknown as AgentBrowserBridge
  const passwords = new RuntimeBrowserPasswordLogin(
    { getRuntimeBrowserPageRegistry: () => registry },
    {
      resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt-1', browserPageId: 'page-1' }),
      resolveBrowserPageWebContents: () => ({ browserPageId: 'page-1', webContents: guest }),
      requireAgentBrowserBridge: () => agentBridge
    }
  )
  expect(await passwords.browserPasswordLogin({ page: 'page-1', submit: true })).toEqual({
    status: 'filled',
    entryId: 'e1'
  })
  expect(bridge.runInPageTurn).toHaveBeenCalledWith('wt-1', 'page-1', expect.any(Function))
  expect(steps).toEqual(['turn'])
  expect(mocks.login).toHaveBeenCalledWith(expect.objectContaining({ guestWebContentsId: 41 }))
})
