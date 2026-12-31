import type { BrowserManager } from '../guest-lifecycle/manager/browser-manager'
import type { AgentBrowserCommandExecutor } from './command-queue/agent-browser-command-executor'
import { AgentPageActionEffects } from './command-queue/agent-page-action-effects'
import { AgentPageCommands } from './command-queue/agent-page-commands'
import { AgentPageQueues } from './command-queue/agent-page-queues'
import { createAgentBrowserCommandGroups } from './commands/agent-browser-command-groups'
import { pageUnavailableError } from './helper-process/agent-browser-command-errors'
import { AgentBrowserHelperCommands } from './helper-process/agent-browser-helper-commands'
import { AgentBrowserHelperProcess } from './helper-process/agent-browser-helper-process'
import { AgentBrowserSessions } from './session-lifecycle/agent-browser-sessions'
import { AgentPageLifecycle } from './session-lifecycle/agent-page-lifecycle'
import { AgentPageInterceptRoutes } from './session-lifecycle/agent-page-intercept-routes'
import { AgentBrowserTabs } from './session-routing/agent-browser-tabs'
import { AgentPageRouting } from './session-routing/agent-page-routing'
import { AgentPageTargets } from './session-routing/agent-page-targets'
import { RegisteredBrowserPages } from './session-routing/registered-browser-pages'
import { SnapshotRefPages } from './session-routing/snapshot-ref-pages'

export type AgentBrowserBridgeOptions = {
  onTabsChanged?: (worktreeId?: string) => void
}

export type AgentBrowserBridgeParts = ReturnType<typeof createAgentBrowserBridgeParts>

export function createAgentBrowserBridgeParts(
  browserManager: BrowserManager,
  options: AgentBrowserBridgeOptions
) {
  const tabsChanged = (worktreeId?: string): void => options.onTabsChanged?.(worktreeId)
  const watchPopupClose = (webContentsId: number): void => lifecycle.watchPopupClose(webContentsId)
  const pages = new RegisteredBrowserPages(browserManager)
  const routing = new AgentPageRouting((pageId) => browserManager.control.isAgentUsingPage(pageId))
  const targets = new AgentPageTargets({ browserManager, pages, routing })
  const refPages = new SnapshotRefPages(browserManager)
  const queues = new AgentPageQueues()

  const helperProcess = new AgentBrowserHelperProcess({
    session: (sessionName) => sessions.get(sessionName),
    retireSession: (sessionName) => sessions.destroy(sessionName),
    commandError: (...args) => helperCommands.commandError(...args)
  })
  const sessions: AgentBrowserSessions = new AgentBrowserSessions({
    browserManager,
    pages,
    helperProcess,
    queues,
    watchPopupClose,
    hasInterceptRoutes: (sessionName) => interceptRoutes.hasRoutes(sessionName),
    forgetAllInterceptRoutes: () => interceptRoutes.forgetAll()
  })
  const interceptRoutes: AgentPageInterceptRoutes = new AgentPageInterceptRoutes({
    sessions,
    queues,
    exec: (...args) => helperCommands.exec(...args),
    commandError: (...args) => helperCommands.commandError(...args)
  })
  const helperCommands: AgentBrowserHelperCommands = new AgentBrowserHelperCommands({
    sessions,
    queues,
    pages,
    interceptRoutes,
    refPages,
    helperProcess
  })
  const lifecycle: AgentPageLifecycle = new AgentPageLifecycle({
    browserManager,
    pages,
    routing,
    targets,
    sessions,
    interceptRoutes,
    tabsChanged
  })

  const effects = new AgentPageActionEffects({
    browserManager,
    pages,
    targets,
    sessions,
    exec: (...args) => helperCommands.exec(...args)
  })
  const commands = new AgentPageCommands({
    browserManager,
    effects,
    interceptRoutes,
    pages,
    queues,
    refPages,
    sessions,
    targets
  })
  const tabs = new AgentBrowserTabs({
    browserManager,
    pages,
    routing,
    commands,
    watchPopupClose,
    tabsChanged
  })

  const executor: AgentBrowserCommandExecutor = {
    browserManager,
    sessions,
    enableRoutes: (...args) => interceptRoutes.enable(...args),
    disableRoutes: (...args) => interceptRoutes.disable(...args),
    enqueueTargetedCommand: (...args) => commands.enqueueTargetedCommand(...args),
    enqueuePageAction: (...args) => commands.enqueuePageAction(...args),
    enqueueInertAction: (...args) => commands.enqueueInertAction(...args),
    execAgentBrowser: <Reply>(
      ...args: Parameters<AgentBrowserCommandExecutor['execAgentBrowser']>
    ) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-browser fixes each command's --json data; the group that sends the command names its shape.
      helperCommands.exec(...args) as Promise<Reply>,
    ensureSession: (...args) => sessions.ensure(...args),
    connectDeviceSession: (...args) => helperCommands.connectDeviceSession(...args),
    assertCommandAdmission: () => sessions.assertCommandAdmission(),
    resolveCommandTarget: (...args) => targets.resolveCommandTarget(...args),
    getRegisteredPageWebContentsId: (...args) => pages.getRegisteredPageWebContentsId(...args),
    getWebContents: (...args) => pages.getWebContents(...args),
    requireTargetWebContents: (...args) => pages.requireTargetWebContents(...args),
    livePageUrls: (...args) => pages.livePageUrls(...args),
    createPageUnavailableError: pageUnavailableError,
    resolveAuthNoticeProfile: (...args) => pages.resolveAuthNoticeProfile(...args),
    forgetDeltaBaseline: (sessionName) => sessions.get(sessionName)?.forgetDeltaBaseline(),
    isSessionScopedToChildFrame: (sessionName) =>
      sessions.get(sessionName)?.scopedToChildFrame === true,
    notePassthroughFrameScope: (...args) => sessions.notePassthroughFrameScope(...args)
  }
  return {
    pages,
    routing,
    targets,
    sessions,
    lifecycle,
    tabs,
    groups: createAgentBrowserCommandGroups(executor)
  }
}
