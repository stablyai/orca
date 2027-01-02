import type { Automation } from '#shared/automations/automation-definition'
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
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
  automationController.changed = (...change) =>
    deps.host.service.parts.bots.workReports.automationChanged(...change)
  const automations = new RuntimeAutomationCommands({
    controller: automationController,
    store,
    notifyAutomationsChanged: (payload) =>
      deps.events.workspaceChanges.notifyAutomationsChanged(payload),
    assertTakesEvents: (automationId) => {
      const leaving = deps.host.service.parts.bots.records.departures.leaving()
      const isOfLeaving = (each: Automation) => leaving.has(each.bot?.botId ?? '')
      if (
        leaving.size > 0 &&
        store?.listAutomations().some((each) => each.id === automationId && isOfLeaving(each))
      ) {
        throw new DeliverAgainError('its bot is being moved')
      }
    },
    servesWithoutWindow: () => deps.window.graphAuthority.servesHeadless
  })
  return { automationController, automations }
}
