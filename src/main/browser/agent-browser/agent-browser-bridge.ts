import type { BrowserManager } from '../guest-lifecycle/manager/browser-manager'
import {
  createAgentBrowserBridgeParts,
  type AgentBrowserBridgeOptions,
  type AgentBrowserBridgeParts as Parts
} from './agent-browser-bridge-parts'
import type { AgentBrowserCommandGroups as Groups } from './commands/agent-browser-command-groups'
import type { AgentBrowserCleanupOptions } from './session-lifecycle/agent-browser-cleanup-options'

type PageScope = [worktreeId?: string, browserPageId?: string]
type TabPick = [webContentsId: number, worktreeId?: string]

/** Runs agents' browser commands on Orca's pages through the agent-browser helper. */
export class AgentBrowserBridge {
  private readonly parts: Parts

  constructor(
    private readonly browser: BrowserManager,
    options: AgentBrowserBridgeOptions = {}
  ) {
    this.parts = createAgentBrowserBridgeParts(browser, options)
  }

  readonly setActiveTab = (...tab: TabPick) => this.parts.tabs.setActiveTab(...tab)
  readonly onTabChanged = (...tab: TabPick) => this.parts.tabs.onTabChanged(...tab)
  readonly tabList = (worktreeId?: string) => this.parts.tabs.tabList(worktreeId)
  readonly tabSwitch = async (index: number | undefined, ...scope: PageScope) =>
    this.parts.tabs.tabSwitch(index, ...scope)
  readonly getPageRowFields = (pageId: string) => this.parts.tabs.getPageRowFields(pageId)

  readonly isRoutedPage = (pageId: string) => this.parts.routing.isRoutedPage(pageId)
  readonly isAgentUsingPage = (pageId: string) => this.browser.control.isAgentUsingPage(pageId)
  readonly personPick = (worktreeId: string) => this.parts.routing.personPick(worktreeId)
  readonly getActiveWebContentsId = () => this.parts.targets.getActiveWebContentsId()
  readonly getRoutedPageId = (worktreeId?: string) => this.parts.targets.getRoutedPageId(worktreeId)
  readonly getPageInfo = (...scope: PageScope) => this.parts.targets.getPageInfo(...scope)
  readonly getActivePageId = (...scope: PageScope) => this.parts.targets.getActivePageId(...scope)

  readonly getRegisteredTabs = (...args: Parameters<Parts['pages']['getRegisteredTabs']>) =>
    this.parts.pages.getRegisteredTabs(...args)
  readonly getRegisteredPageWebContentsId = (pageId: string, worktreeId?: string) =>
    this.parts.pages.getRegisteredPageWebContentsId(pageId, worktreeId)
  readonly tabWorktreeIds = () => this.parts.pages.tabWorktreeIds()
  readonly getRemoteTabFaviconUrl = (pageId: string) =>
    this.browser.rowState.getBrowserPageRemoteTabFaviconUrl(pageId)
  readonly getPageNavigationState = (pageId: string) =>
    this.browser.rowState.getBrowserPageNavigationState(pageId)
  readonly isListedServerPopupPage = (pageId: string) =>
    this.browser.isListedServerPopupPage(pageId)
  readonly hasListedServerPopupPages = (worktreeId?: string) =>
    this.browser.hasListedServerPopupPages(worktreeId)
  readonly closePopupPage = (pageId: string) => this.browser.closePopupPage(pageId)

  readonly onTabClosed = (guestId: number) => this.parts.lifecycle.onTabClosed(guestId)
  readonly onPageClosed = (pageId: string) => this.parts.lifecycle.onPageClosed(pageId)
  readonly onProcessSwap = (...args: Parameters<Parts['lifecycle']['onProcessSwap']>) =>
    this.parts.lifecycle.onProcessSwap(...args)
  readonly holdsPageNetworkState = (pageId: string) =>
    this.parts.lifecycle.holdsPageNetworkState(pageId)
  /**
   * Runs work in the page's command turn, between the agent's commands, without starting an
   * agent-browser session. A saved-login fill runs here, so a capture, route, screenshot or download
   * queued before it has ended, and published its state, before the fill checks for one.
   */
  readonly runInPageTurn = <T>(
    worktreeId: string | undefined,
    pageId: string,
    work: () => Promise<T>
  ) =>
    this.parts.commands.enqueueTargetedCommand(worktreeId, pageId, work, { ensureSession: false })
  readonly sweepOrphanedSessions = () => this.parts.sessions.sweepOrphans()
  readonly destroyAllSessions = (options?: AgentBrowserCleanupOptions) =>
    this.parts.sessions.destroyAll(options)

  goto(...args: Parameters<Groups['navigation']['goto']>) {
    return this.parts.groups.navigation.goto(...args)
  }

  back(...args: Parameters<Groups['navigation']['back']>) {
    return this.parts.groups.navigation.back(...args)
  }

  forward(...args: Parameters<Groups['navigation']['forward']>) {
    return this.parts.groups.navigation.forward(...args)
  }

  stop(...args: Parameters<Groups['navigation']['stop']>) {
    return this.parts.groups.navigation.stop(...args)
  }

  reload(...args: Parameters<Groups['navigation']['reload']>) {
    return this.parts.groups.navigation.reload(...args)
  }

  click(...args: Parameters<Groups['elements']['click']>) {
    return this.parts.groups.elements.click(...args)
  }

  dblclick(...args: Parameters<Groups['elements']['dblclick']>) {
    return this.parts.groups.elements.dblclick(...args)
  }

  hover(...args: Parameters<Groups['elements']['hover']>) {
    return this.parts.groups.elements.hover(...args)
  }

  drag(...args: Parameters<Groups['elements']['drag']>) {
    return this.parts.groups.elements.drag(...args)
  }

  focus(...args: Parameters<Groups['elements']['focus']>) {
    return this.parts.groups.elements.focus(...args)
  }

  fill(...args: Parameters<Groups['elements']['fill']>) {
    return this.parts.groups.elements.fill(...args)
  }

  clear(...args: Parameters<Groups['elements']['clear']>) {
    return this.parts.groups.elements.clear(...args)
  }

  select(...args: Parameters<Groups['elements']['select']>) {
    return this.parts.groups.elements.select(...args)
  }

  selectAll(...args: Parameters<Groups['elements']['selectAll']>) {
    return this.parts.groups.elements.selectAll(...args)
  }

  check(...args: Parameters<Groups['elements']['check']>) {
    return this.parts.groups.elements.check(...args)
  }

  scroll(...args: Parameters<Groups['elements']['scroll']>) {
    return this.parts.groups.elements.scroll(...args)
  }

  scrollIntoView(...args: Parameters<Groups['elements']['scrollIntoView']>) {
    return this.parts.groups.elements.scrollIntoView(...args)
  }

  highlight(...args: Parameters<Groups['elements']['highlight']>) {
    return this.parts.groups.elements.highlight(...args)
  }

  find(...args: Parameters<Groups['elements']['find']>) {
    return this.parts.groups.elements.find(...args)
  }

  mouseMove(...args: Parameters<Groups['pointer']['mouseMove']>) {
    return this.parts.groups.pointer.mouseMove(...args)
  }

  mouseDown(...args: Parameters<Groups['pointer']['mouseDown']>) {
    return this.parts.groups.pointer.mouseDown(...args)
  }

  mouseUp(...args: Parameters<Groups['pointer']['mouseUp']>) {
    return this.parts.groups.pointer.mouseUp(...args)
  }

  mouseWheel(...args: Parameters<Groups['pointer']['mouseWheel']>) {
    return this.parts.groups.pointer.mouseWheel(...args)
  }

  mouseClick(...args: Parameters<Groups['mouseClicks']['mouseClick']>) {
    return this.parts.groups.mouseClicks.mouseClick(...args)
  }

  keypress(...args: Parameters<Groups['keys']['keypress']>) {
    return this.parts.groups.keys.keypress(...args)
  }

  type(...args: Parameters<Groups['keys']['type']>) {
    return this.parts.groups.keys.type(...args)
  }

  keyboardInsertText(...args: Parameters<Groups['keys']['keyboardInsertText']>) {
    return this.parts.groups.keys.keyboardInsertText(...args)
  }

  upload(...args: Parameters<Groups['files']['upload']>) {
    return this.parts.groups.files.upload(...args)
  }

  download(...args: Parameters<Groups['files']['download']>) {
    return this.parts.groups.files.download(...args)
  }

  dropFiles(...args: Parameters<Groups['files']['dropFiles']>) {
    return this.parts.groups.files.dropFiles(...args)
  }

  snapshot(...args: Parameters<Groups['pageRead']['snapshot']>) {
    return this.parts.groups.pageRead.snapshot(...args)
  }

  get(...args: Parameters<Groups['pageRead']['get']>) {
    return this.parts.groups.pageRead.get(...args)
  }

  is(...args: Parameters<Groups['pageRead']['is']>) {
    return this.parts.groups.pageRead.is(...args)
  }

  wait(...args: Parameters<Groups['pageRead']['wait']>) {
    return this.parts.groups.pageRead.wait(...args)
  }

  screenshot(...args: Parameters<Groups['capture']['screenshot']>) {
    return this.parts.groups.capture.screenshot(...args)
  }

  fullPageScreenshot(...args: Parameters<Groups['capture']['fullPageScreenshot']>) {
    return this.parts.groups.capture.fullPageScreenshot(...args)
  }

  evaluate(...args: Parameters<Groups['capture']['evaluate']>) {
    return this.parts.groups.capture.evaluate(...args)
  }

  pdf(...args: Parameters<Groups['capture']['pdf']>) {
    return this.parts.groups.capture.pdf(...args)
  }

  setViewport(...args: Parameters<Groups['emulation']['setViewport']>) {
    return this.parts.groups.emulation.setViewport(...args)
  }

  resetViewport(...args: Parameters<Groups['emulation']['resetViewport']>) {
    return this.parts.groups.emulation.resetViewport(...args)
  }

  setGeolocation(...args: Parameters<Groups['emulation']['setGeolocation']>) {
    return this.parts.groups.emulation.setGeolocation(...args)
  }

  setDevice(...args: Parameters<Groups['emulation']['setDevice']>) {
    return this.parts.groups.emulation.setDevice(...args)
  }

  setOffline(...args: Parameters<Groups['emulation']['setOffline']>) {
    return this.parts.groups.emulation.setOffline(...args)
  }

  setHeaders(...args: Parameters<Groups['emulation']['setHeaders']>) {
    return this.parts.groups.emulation.setHeaders(...args)
  }

  setCredentials(...args: Parameters<Groups['emulation']['setCredentials']>) {
    return this.parts.groups.emulation.setCredentials(...args)
  }

  setMedia(...args: Parameters<Groups['emulation']['setMedia']>) {
    return this.parts.groups.emulation.setMedia(...args)
  }

  cookieGet(...args: Parameters<Groups['storage']['cookieGet']>) {
    return this.parts.groups.storage.cookieGet(...args)
  }

  cookieSet(...args: Parameters<Groups['storage']['cookieSet']>) {
    return this.parts.groups.storage.cookieSet(...args)
  }

  cookieDelete(...args: Parameters<Groups['storage']['cookieDelete']>) {
    return this.parts.groups.storage.cookieDelete(...args)
  }

  storageLocalGet(...args: Parameters<Groups['storage']['storageLocalGet']>) {
    return this.parts.groups.storage.storageLocalGet(...args)
  }

  storageLocalSet(...args: Parameters<Groups['storage']['storageLocalSet']>) {
    return this.parts.groups.storage.storageLocalSet(...args)
  }

  storageLocalClear(...args: Parameters<Groups['storage']['storageLocalClear']>) {
    return this.parts.groups.storage.storageLocalClear(...args)
  }

  storageSessionGet(...args: Parameters<Groups['storage']['storageSessionGet']>) {
    return this.parts.groups.storage.storageSessionGet(...args)
  }

  storageSessionSet(...args: Parameters<Groups['storage']['storageSessionSet']>) {
    return this.parts.groups.storage.storageSessionSet(...args)
  }

  storageSessionClear(...args: Parameters<Groups['storage']['storageSessionClear']>) {
    return this.parts.groups.storage.storageSessionClear(...args)
  }

  clipboardRead(...args: Parameters<Groups['storage']['clipboardRead']>) {
    return this.parts.groups.storage.clipboardRead(...args)
  }

  clipboardWrite(...args: Parameters<Groups['storage']['clipboardWrite']>) {
    return this.parts.groups.storage.clipboardWrite(...args)
  }

  interceptEnable(...args: Parameters<Groups['network']['interceptEnable']>) {
    return this.parts.groups.network.interceptEnable(...args)
  }

  interceptDisable(...args: Parameters<Groups['network']['interceptDisable']>) {
    return this.parts.groups.network.interceptDisable(...args)
  }

  interceptList(...args: Parameters<Groups['network']['interceptList']>) {
    return this.parts.groups.network.interceptList(...args)
  }

  captureStart(...args: Parameters<Groups['network']['captureStart']>) {
    return this.parts.groups.network.captureStart(...args)
  }

  captureStop(...args: Parameters<Groups['network']['captureStop']>) {
    return this.parts.groups.network.captureStop(...args)
  }

  consoleLog(...args: Parameters<Groups['network']['consoleLog']>) {
    return this.parts.groups.network.consoleLog(...args)
  }

  networkLog(...args: Parameters<Groups['network']['networkLog']>) {
    return this.parts.groups.network.networkLog(...args)
  }

  dialogAccept(...args: Parameters<Groups['dialogs']['dialogAccept']>) {
    return this.parts.groups.dialogs.dialogAccept(...args)
  }

  dialogDismiss(...args: Parameters<Groups['dialogs']['dialogDismiss']>) {
    return this.parts.groups.dialogs.dialogDismiss(...args)
  }

  zoom(...args: Parameters<Groups['pageView']['zoom']>) {
    return this.parts.groups.pageView.zoom(...args)
  }

  siteDisplay(...args: Parameters<Groups['pageView']['siteDisplay']>) {
    return this.parts.groups.pageView.siteDisplay(...args)
  }

  setSiteColorScheme(...args: Parameters<Groups['pageView']['setSiteColorScheme']>) {
    return this.parts.groups.pageView.setSiteColorScheme(...args)
  }

  setSiteFitWidth(...args: Parameters<Groups['pageView']['setSiteFitWidth']>) {
    return this.parts.groups.pageView.setSiteFitWidth(...args)
  }

  findInPage(...args: Parameters<Groups['pageView']['findInPage']>) {
    return this.parts.groups.pageView.findInPage(...args)
  }

  stopFindInPage(...args: Parameters<Groups['pageView']['stopFindInPage']>) {
    return this.parts.groups.pageView.stopFindInPage(...args)
  }

  setAudioMuted(...args: Parameters<Groups['pageView']['setAudioMuted']>) {
    return this.parts.groups.pageView.setAudioMuted(...args)
  }

  replaceMisspelling(...args: Parameters<Groups['pageMenu']['replaceMisspelling']>) {
    return this.parts.groups.pageMenu.replaceMisspelling(...args)
  }

  addWordToDictionary(...args: Parameters<Groups['pageMenu']['addWordToDictionary']>) {
    return this.parts.groups.pageMenu.addWordToDictionary(...args)
  }

  saveImage(...args: Parameters<Groups['pageMenu']['saveImage']>) {
    return this.parts.groups.pageMenu.saveImage(...args)
  }

  readImage(...args: Parameters<Groups['pageMenu']['readImage']>) {
    return this.parts.groups.pageMenu.readImage(...args)
  }

  exec(...args: Parameters<Groups['passthrough']['exec']>) {
    return this.parts.groups.passthrough.exec(...args)
  }
}
