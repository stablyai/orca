import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import {
  navigationTargetsClients,
  navigationTargetsHost
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { toRuntimeActivateWorktreeEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type {
  ActivateWorktreeContext,
  RuntimeNotifier
} from '../../client/events/runtime-notifier-contract'
import type { RuntimeClientEventBus } from '../../client/events/runtime-client-event-bus'

export type RuntimeWorkspaceNavigationHost = {
  getNotifier(): Pick<RuntimeNotifier, 'activateWorktree'> | null
  emitClientEvent: RuntimeClientEventBus['emit']
}

export class RuntimeWorkspaceNavigation {
  constructor(private readonly host: RuntimeWorkspaceNavigationHost) {}

  /** `setup` and `defaultTabs` go to the host window only: main tried and failed to start them. */
  activate(
    repoId: string,
    worktreeId: string,
    setup?: CreateWorktreeResult['setup'],
    startup?: WorktreeStartupLaunch,
    defaultTabs?: CreateWorktreeResult['defaultTabs'],
    navigationTarget?: RuntimeNavigationTarget,
    providesInitialSurface?: boolean,
    context?: ActivateWorktreeContext
  ): void {
    const navigation = navigationTarget ?? 'host'
    if (navigationTargetsHost(navigation)) {
      this.activateOnHost(
        repoId,
        worktreeId,
        setup,
        startup,
        defaultTabs,
        providesInitialSurface,
        context
      )
    }
    if (navigationTargetsClients(navigation)) {
      this.activateOnClients(repoId, worktreeId, startup, navigation, providesInitialSurface)
    }
  }

  activateOnHost(
    repoId: string,
    worktreeId: string,
    setup?: CreateWorktreeResult['setup'],
    startup?: WorktreeStartupLaunch,
    defaultTabs?: CreateWorktreeResult['defaultTabs'],
    providesInitialSurface?: boolean,
    context?: ActivateWorktreeContext
  ): boolean {
    const sent = this.host
      .getNotifier()
      ?.activateWorktree(
        repoId,
        worktreeId,
        setup,
        startup,
        defaultTabs,
        providesInitialSurface,
        context
      )
    return sent === true
  }

  activateOnClients(
    repoId: string,
    worktreeId: string,
    startup?: WorktreeStartupLaunch,
    navigation: RuntimeNavigationTarget = 'clients',
    providesInitialSurface?: boolean
  ): void {
    this.host.emitClientEvent(
      toRuntimeActivateWorktreeEvent(
        repoId,
        worktreeId,
        undefined,
        startup,
        undefined,
        navigation,
        providesInitialSurface
      )
    )
  }
}
