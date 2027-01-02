import type { RuntimeCommandsDeps } from '../../construction/runtime-commands-contract'
import { RuntimeAutomationCommands } from './runtime-automation-commands'
import { RuntimeAutomationController } from './runtime-automation-controller'

type AutomationDeps = Pick<
  RuntimeCommandsDeps,
  'host' | 'catalog' | 'events' | 'window' | 'chatHost' | 'projects'
>

export function createRuntimeAutomations(deps: AutomationDeps): {
  automationController: RuntimeAutomationController
  automations: RuntimeAutomationCommands
} {
  const { store } = deps.host
  const automationController = new RuntimeAutomationController(store, {
    showRepo: (...args) => deps.projects().repositories.settings.show(...args),
    showManagedWorktree: (...args) => deps.catalog.showManagedWorktree(...args),
    supportsAutomationChat: (...args) => deps.chatHost.supportsAutomationChat(...args)
  })
  const automations = new RuntimeAutomationCommands({
    controller: automationController,
    store,
    notifyAutomationsChanged: (payload) =>
      deps.events.workspaceChanges.notifyAutomationsChanged(payload),
    automationChanged: (...change) =>
      deps.host.service.parts.bots.workReports.automationChanged(...change),
    servesWithoutWindow: () => deps.window.graphAuthority.servesHeadless
  })
  return { automationController, automations }
}
