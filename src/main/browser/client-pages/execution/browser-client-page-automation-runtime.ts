import type { BrowserClientAutomationMethod } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import type { AgentBrowserBridge } from '../../agent-browser/agent-browser-bridge'
import type { BrowserGuestRegistration } from '../../guest-lifecycle/manager/registration/browser-manager-registration'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import { BrowserClientPageCommandError } from './browser-client-page-command-failure'
import type { BrowserRoutePageGuestIdentity } from '../../routing/guest-authority/browser-route-page-authority'

type AutomationPageInput = {
  browserPageId: string
  pageHostGeneration: number
  browserProfileId: string
  method: BrowserClientAutomationMethod
  params: Record<string, unknown>
  agent: boolean
  registration: BrowserRoutePageGuestIdentity
}

type AutomationPageRetirement = Pick<
  AutomationPageInput,
  'browserPageId' | 'pageHostGeneration' | 'registration'
> & { keepGuestBinding?: boolean }

type AutomationBrowserManager = Pick<
  BrowserManager,
  'getGuestWebContentsId' | 'registerGuest' | 'unregisterGuest'
>

type AutomationRuntimeDependencies = {
  browserManager?: AutomationBrowserManager
  loadBrowserManager?: () => Promise<AutomationBrowserManager>
  getAgentBrowserBridge(): Pick<AgentBrowserBridge, 'onTabClosed'> | null
  executeRpc: BrowserClientPageAutomationRpc
}

export type BrowserClientPageAutomationRpc = (
  method: BrowserClientAutomationMethod,
  params: Record<string, unknown>,
  agent: boolean,
  signal: AbortSignal
) => Promise<unknown>

type AutomationRegistration = {
  pageHostGeneration: number
  webContentsId: number
}

export class BrowserClientPageAutomationRuntime {
  private readonly registrations = new Map<string, AutomationRegistration>()

  constructor(private readonly dependencies: AutomationRuntimeDependencies) {}

  private resolveBrowserManager(): Promise<AutomationBrowserManager> {
    if (this.dependencies.browserManager) {
      return Promise.resolve(this.dependencies.browserManager)
    }
    if (this.dependencies.loadBrowserManager) {
      return this.dependencies.loadBrowserManager()
    }
    return Promise.reject(new Error('browser_client_page_automation_runtime_unavailable'))
  }

  async execute(input: AutomationPageInput, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) {
      throw new BrowserClientPageCommandError('browser_client_page_command_aborted')
    }
    await this.requireRegistration(input)
    const { page: _page, worktree: _worktree, ...params } = input.params
    return this.dependencies.executeRpc(
      input.method,
      { ...params, page: input.browserPageId },
      input.agent,
      signal
    )
  }

  async retire(input: AutomationPageRetirement): Promise<void> {
    const current = this.registrations.get(input.browserPageId)
    if (
      !current ||
      current.pageHostGeneration !== input.pageHostGeneration ||
      current.webContentsId !== input.registration.webContentsId
    ) {
      return
    }
    const bridge = this.dependencies.getAgentBrowserBridge()
    if (bridge) {
      await bridge.onTabClosed(current.webContentsId)
    }
    if (!input.keepGuestBinding) {
      const manager = await this.resolveBrowserManager()
      if (manager.getGuestWebContentsId(input.browserPageId) === current.webContentsId) {
        manager.unregisterGuest(input.browserPageId)
      }
    }
    this.registrations.delete(input.browserPageId)
  }

  private async requireRegistration(input: AutomationPageInput): Promise<void> {
    const current = this.registrations.get(input.browserPageId)
    if (current) {
      if (
        current.pageHostGeneration !== input.pageHostGeneration ||
        current.webContentsId !== input.registration.webContentsId
      ) {
        throw new BrowserClientPageCommandError('browser_client_page_automation_registration_stale')
      }
      return
    }
    const manager = await this.resolveBrowserManager()
    const registeredWebContentsId = manager.getGuestWebContentsId(input.browserPageId)
    if (
      registeredWebContentsId !== null &&
      registeredWebContentsId !== input.registration.webContentsId
    ) {
      throw new BrowserClientPageCommandError('browser_client_page_automation_registration_stale')
    }
    if (registeredWebContentsId === null) {
      const registration: BrowserGuestRegistration = {
        browserPageId: input.browserPageId,
        workspaceId: '',
        worktreeId: '',
        sessionProfileId: input.browserProfileId,
        webContentsId: input.registration.webContentsId,
        rendererWebContentsId: input.registration.rendererWebContentsId
      }
      if (!manager.registerGuest(registration)) {
        throw new BrowserClientPageCommandError(
          'browser_client_page_automation_registration_failed'
        )
      }
    }
    this.registrations.set(input.browserPageId, {
      pageHostGeneration: input.pageHostGeneration,
      webContentsId: input.registration.webContentsId
    })
  }
}

let configuredRuntime: BrowserClientPageAutomationRuntime | null = null

export function configureBrowserClientPageAutomationRuntime(
  dependencies: AutomationRuntimeDependencies
): void {
  configuredRuntime = new BrowserClientPageAutomationRuntime(dependencies)
}

export function executeBrowserClientPageAutomation(
  input: AutomationPageInput,
  signal: AbortSignal
): Promise<unknown> {
  if (!configuredRuntime) {
    return Promise.reject(new Error('browser_client_page_automation_runtime_unavailable'))
  }
  return configuredRuntime.execute(input, signal)
}

export function retireBrowserClientPageAutomation(input: AutomationPageRetirement): Promise<void> {
  return configuredRuntime?.retire(input) ?? Promise.resolve()
}
