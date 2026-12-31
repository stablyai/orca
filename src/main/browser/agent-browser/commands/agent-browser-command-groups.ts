import { AgentBrowserCaptureCommands } from './agent-browser-capture-commands'
import { AgentBrowserDialogCommands } from './agent-browser-dialog-commands'
import { AgentBrowserElementCommands } from './agent-browser-element-commands'
import { AgentBrowserEmulationCommands } from './agent-browser-emulation-commands'
import { AgentBrowserFileCommands } from './agent-browser-file-commands'
import { AgentBrowserKeyCommands } from './agent-browser-key-commands'
import { AgentBrowserMouseClickCommands } from './agent-browser-mouse-click-commands'
import { AgentBrowserNavigationCommands } from './agent-browser-navigation-commands'
import { AgentBrowserNetworkCommands } from './agent-browser-network-commands'
import { AgentBrowserPageMenuCommands } from './agent-browser-page-menu-commands'
import { AgentBrowserPageReadCommands } from './agent-browser-page-read-commands'
import { AgentBrowserPageViewCommands } from './agent-browser-page-view-commands'
import { AgentBrowserPassthroughCommands } from './agent-browser-passthrough-commands'
import { AgentBrowserPointerCommands } from './agent-browser-pointer-commands'
import { AgentBrowserStorageCommands } from './agent-browser-storage-commands'
import { AgentBrowserElementCalls } from './agent-browser-element-calls'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'

export type AgentBrowserCommandGroups = ReturnType<typeof createAgentBrowserCommandGroups>

export function createAgentBrowserCommandGroups(executor: AgentBrowserCommandExecutor) {
  const elementCalls = new AgentBrowserElementCalls(executor)
  const keys = new AgentBrowserKeyCommands(executor)
  return {
    keys,
    navigation: new AgentBrowserNavigationCommands(executor),
    elements: new AgentBrowserElementCommands(executor, elementCalls, keys),
    pointer: new AgentBrowserPointerCommands(executor),
    mouseClicks: new AgentBrowserMouseClickCommands(executor),
    files: new AgentBrowserFileCommands(executor, elementCalls),
    pageRead: new AgentBrowserPageReadCommands(executor, elementCalls),
    capture: new AgentBrowserCaptureCommands(executor),
    emulation: new AgentBrowserEmulationCommands(executor),
    storage: new AgentBrowserStorageCommands(executor),
    network: new AgentBrowserNetworkCommands(executor),
    dialogs: new AgentBrowserDialogCommands(executor),
    pageView: new AgentBrowserPageViewCommands(executor),
    pageMenu: new AgentBrowserPageMenuCommands(executor),
    passthrough: new AgentBrowserPassthroughCommands(executor)
  }
}
