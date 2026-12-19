import { expect, it } from 'vitest'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import { ExternalChromiumBrowserProcess } from './external-chromium-browser-process'

it('rejects cookie changes before accessing an attached Chromium profile', async () => {
  const browser = new ExternalChromiumBrowserProcess(
    'unused-agent-browser',
    { provider: 'chromium', cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/fixture' },
    '/unused-orca-state'
  )
  const unexpectedHostCall = (): never => {
    throw new Error('Cookie changes must be rejected before resolving a browser page')
  }
  const host: RuntimeBrowserCommandHost = {
    getRuntimeId: unexpectedHostCall,
    getAgentBrowserBridge: unexpectedHostCall,
    resolveWorkspaceSelector: unexpectedHostCall,
    resolveBrowserWorkspace: unexpectedHostCall,
    resolveBrowserNetworkExecutionHost: unexpectedHostCall,
    getBrowserHostLeaseRegistry: unexpectedHostCall,
    getBrowserHostRequestRegistry: unexpectedHostCall,
    getRuntimeBrowserPageRegistry: unexpectedHostCall,
    getAuthoritativeWindowId: unexpectedHostCall,
    getAvailableAuthoritativeWindowId: unexpectedHostCall,
    getOffscreenBrowserBackend: unexpectedHostCall,
    notifyBrowserPageList: unexpectedHostCall
  }
  const commands = browser.createCommands(host)
  await expect(commands.browserCookieDelete({ name: 'draft' })).rejects.toMatchObject({
    code: 'browser_command_unavailable'
  })
  await expect(commands.browserCookieSet({ name: 'draft', value: 'sample' })).rejects.toMatchObject(
    {
      code: 'browser_command_unavailable'
    }
  )
})
