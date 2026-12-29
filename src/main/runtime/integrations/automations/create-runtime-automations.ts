import type { RuntimeCommandsDeps } from '../../construction/runtime-commands-contract'
import {
  installRuntimeAutomations,
  type RuntimeAutomationCommandSurface
} from './runtime-automation-command-surface'
import type { RuntimeAutomationCommandsHost } from './runtime-automation-commands'
import type { RuntimeAutomationController } from './runtime-automation-controller'
import type { AutomationChatSupport } from './runtime-automation-default-surface'
import type { RuntimeAutomationTargetResolvers } from './runtime-automation-target'

type AutomationDeps = Pick<
  RuntimeCommandsDeps,
  'host' | 'catalog' | 'events' | 'window' | 'chatHost' | 'projects'
>

/** What automations ask of the runtime. Its own keys must stay the installed commands alone: the
 *  service copies them all. */
class RuntimeAutomationsTarget
  implements
    RuntimeAutomationTargetResolvers,
    Pick<RuntimeAutomationCommandsHost, 'notifyAutomationsChanged' | 'servesWithoutWindow'>
{
  readonly #deps: AutomationDeps

  constructor(deps: AutomationDeps) {
    this.#deps = deps
  }

  showRepo(
    ...args: Parameters<RuntimeAutomationTargetResolvers['showRepo']>
  ): ReturnType<RuntimeAutomationTargetResolvers['showRepo']> {
    return this.#deps.projects().repositories.settings.show(...args)
  }

  showManagedWorktree(
    ...args: Parameters<RuntimeAutomationTargetResolvers['showManagedWorktree']>
  ): ReturnType<RuntimeAutomationTargetResolvers['showManagedWorktree']> {
    return this.#deps.catalog.showManagedWorktree(...args)
  }

  supportsAutomationChat(
    ...args: Parameters<AutomationChatSupport>
  ): ReturnType<AutomationChatSupport> {
    return this.#deps.chatHost.supportsAutomationChat(...args)
  }

  notifyAutomationsChanged(
    ...args: Parameters<RuntimeAutomationCommandsHost['notifyAutomationsChanged']>
  ): void {
    this.#deps.events.workspaceChanges.notifyAutomationsChanged(...args)
  }

  servesWithoutWindow(): boolean {
    return this.#deps.window.graphAuthority.servesHeadless
  }
}

export function createRuntimeAutomations(deps: AutomationDeps): {
  automation: RuntimeAutomationController
  automations: RuntimeAutomationCommandSurface
} {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installRuntimeAutomations assigns every command of the surface before anything reads one.
  const automations = new RuntimeAutomationsTarget(deps) as RuntimeAutomationsTarget &
    RuntimeAutomationCommandSurface
  return { automation: installRuntimeAutomations(automations, deps.host.store), automations }
}
