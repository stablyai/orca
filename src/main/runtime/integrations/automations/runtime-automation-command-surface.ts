import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  RuntimeAutomationCommands,
  type RuntimeAutomationCommandsHost
} from './runtime-automation-commands'
import { RuntimeAutomationController } from './runtime-automation-controller'

type RuntimeAutomationTarget = RuntimeAutomationCommandSurface &
  ConstructorParameters<typeof RuntimeAutomationController>[1] &
  Pick<RuntimeAutomationCommandsHost, 'notifyAutomationsChanged' | 'servesWithoutWindow'>

export type RuntimeAutomationCommandSurface = {
  listAutomations: RuntimeAutomationCommands['list']
  listAutomationsForScope: RuntimeAutomationCommands['listForScope']
  showAutomation: RuntimeAutomationCommands['show']
  createAutomation: RuntimeAutomationCommands['create']
  updateAutomation: RuntimeAutomationCommands['update']
  updateAutomations: RuntimeAutomationCommands['updateMany']
  deleteAutomation: RuntimeAutomationCommands['delete']
  removeEndedWait: RuntimeAutomationCommands['removeEndedWait']
  automationOwnerPrecondition: RuntimeAutomationCommands['ownerPrecondition']
  listAutomationRuns: RuntimeAutomationCommands['listRuns']
  listAutomationRunsByAutomation: RuntimeAutomationCommands['listRunsByAutomation']
  listAutomationRunsPage: RuntimeAutomationCommands['listRunsPage']
  showAutomationRun: RuntimeAutomationCommands['showRun']
  runAutomationNow: RuntimeAutomationCommands['runNow']
  rerunAutomation: RuntimeAutomationCommands['rerun']
  runAutomationForEvent: RuntimeAutomationCommands['runForEvent']
  cancelAutomationRun: RuntimeAutomationCommands['cancelRun']
  redeliverAutomationRun: RuntimeAutomationCommands['redeliverRun']
  moveAutomationRunChat: RuntimeAutomationCommands['moveRunChat']
  releaseFinishedAutomationRunTerminals: RuntimeAutomationCommands['releaseFinishedRunTerminals']
  setAutomationService: RuntimeAutomationCommands['setService']
  deferAutomationService: RuntimeAutomationCommands['deferService']
  getWebhooks: RuntimeAutomationCommands['getWebhooks']
  setWebhooks: RuntimeAutomationCommands['setWebhooks']
}

/** Puts the automation API on the runtime and returns the controller behind it. */
export function installRuntimeAutomations(
  target: RuntimeAutomationTarget,
  store: RuntimeStore | null
): RuntimeAutomationController {
  const controller = new RuntimeAutomationController(store, target)
  const automations = new RuntimeAutomationCommands({
    controller,
    store,
    notifyAutomationsChanged: (payload) => target.notifyAutomationsChanged(payload),
    servesWithoutWindow: () => target.servesWithoutWindow(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the target is the runtime the surface is installed on.
    runtime: () => target as unknown as OrcaRuntimeService
  })
  Object.assign(target, {
    listAutomations: automations.list.bind(automations),
    listAutomationsForScope: automations.listForScope.bind(automations),
    showAutomation: automations.show.bind(automations),
    createAutomation: automations.create.bind(automations),
    updateAutomation: automations.update.bind(automations),
    updateAutomations: automations.updateMany.bind(automations),
    deleteAutomation: automations.delete.bind(automations),
    removeEndedWait: automations.removeEndedWait.bind(automations),
    automationOwnerPrecondition: automations.ownerPrecondition.bind(automations),
    listAutomationRuns: automations.listRuns.bind(automations),
    listAutomationRunsByAutomation: automations.listRunsByAutomation.bind(automations),
    listAutomationRunsPage: automations.listRunsPage.bind(automations),
    showAutomationRun: automations.showRun.bind(automations),
    runAutomationNow: automations.runNow.bind(automations),
    rerunAutomation: automations.rerun.bind(automations),
    runAutomationForEvent: automations.runForEvent.bind(automations),
    cancelAutomationRun: automations.cancelRun.bind(automations),
    redeliverAutomationRun: automations.redeliverRun.bind(automations),
    moveAutomationRunChat: automations.moveRunChat.bind(automations),
    releaseFinishedAutomationRunTerminals:
      automations.releaseFinishedRunTerminals.bind(automations),
    setAutomationService: automations.setService.bind(automations),
    deferAutomationService: automations.deferService.bind(automations),
    getWebhooks: automations.getWebhooks.bind(automations),
    setWebhooks: automations.setWebhooks.bind(automations)
  } satisfies RuntimeAutomationCommandSurface)
  return controller
}
