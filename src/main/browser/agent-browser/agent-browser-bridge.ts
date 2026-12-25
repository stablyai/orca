import { AgentBrowserCaptureCommands } from './commands/agent-browser-capture-commands'
import { AgentBrowserDialogCommands } from './commands/agent-browser-dialog-commands'
import { AgentBrowserElementCommands } from './commands/agent-browser-element-commands'
import { AgentBrowserEmulationCommands } from './commands/agent-browser-emulation-commands'
import { AgentBrowserFileCommands } from './commands/agent-browser-file-commands'
import { AgentBrowserKeyCommands } from './commands/agent-browser-key-commands'
import { AgentBrowserMouseClickCommands } from './commands/agent-browser-mouse-click-commands'
import { AgentBrowserNavigationCommands } from './commands/agent-browser-navigation-commands'
import { AgentBrowserNetworkCommands } from './commands/agent-browser-network-commands'
import { AgentBrowserPageMenuCommands } from './commands/agent-browser-page-menu-commands'
import { AgentBrowserPageReadCommands } from './commands/agent-browser-page-read-commands'
import { AgentBrowserPageViewCommands } from './commands/agent-browser-page-view-commands'
import { AgentBrowserPassthroughCommands } from './commands/agent-browser-passthrough-commands'
import { AgentBrowserPointerCommands } from './commands/agent-browser-pointer-commands'
import { AgentBrowserStorageCommands } from './commands/agent-browser-storage-commands'
import { AgentBrowserElementCalls } from './commands/agent-browser-element-calls'
import type { AgentBrowserCommandExecutor } from './command-queue/agent-browser-command-executor'
import { AgentBrowserBridgeQueue } from './command-queue/agent-browser-bridge-queue'

export class AgentBrowserBridge extends AgentBrowserBridgeQueue {
  private readonly executor: AgentBrowserCommandExecutor = {
    browserManager: this.browserManager,
    sessions: this.sessions,
    enableRoutes: (...args) => this.enableRoutes(...args),
    disableRoutes: (...args) => this.disableRoutes(...args),
    enqueueTargetedCommand: (...args) => this.enqueueTargetedCommand(...args),
    enqueuePageAction: (...args) => this.enqueuePageAction(...args),
    enqueueInertAction: (...args) => this.enqueueInertAction(...args),
    execAgentBrowser: <Reply>(
      ...args: Parameters<AgentBrowserCommandExecutor['execAgentBrowser']>
    ) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-browser fixes each command's --json data; the group that sends the command names its shape.
      this.execAgentBrowser(...args) as Promise<Reply>,
    ensureSession: (...args) => this.ensureSession(...args),
    connectDeviceSession: (...args) => this.connectDeviceSession(...args),
    assertCommandAdmission: (...args) => this.assertCommandAdmission(...args),
    resolveCommandTarget: (...args) => this.resolveCommandTarget(...args),
    getRegisteredPageWebContentsId: (...args) => this.getRegisteredPageWebContentsId(...args),
    getWebContents: (...args) => this.getWebContents(...args),
    requireTargetWebContents: (...args) => this.requireTargetWebContents(...args),
    livePageUrls: (...args) => this.livePageUrls(...args),
    createPageUnavailableError: (...args) => this.createPageUnavailableError(...args),
    resolveAuthNoticeProfile: (...args) => this.resolveAuthNoticeProfile(...args),
    forgetDeltaBaseline: (...args) => this.forgetDeltaBaseline(...args),
    isSessionScopedToChildFrame: (...args) => this.isSessionScopedToChildFrame(...args),
    notePassthroughFrameScope: (...args) => this.notePassthroughFrameScope(...args)
  }
  private readonly elementCalls = new AgentBrowserElementCalls(this.executor)
  private readonly keys = new AgentBrowserKeyCommands(this.executor)
  private readonly navigation = new AgentBrowserNavigationCommands(this.executor)
  private readonly elements = new AgentBrowserElementCommands(
    this.executor,
    this.elementCalls,
    this.keys
  )
  private readonly pointer = new AgentBrowserPointerCommands(this.executor)
  private readonly mouseClicks = new AgentBrowserMouseClickCommands(this.executor)
  private readonly files = new AgentBrowserFileCommands(this.executor, this.elementCalls)
  private readonly pageRead = new AgentBrowserPageReadCommands(this.executor, this.elementCalls)
  private readonly capture = new AgentBrowserCaptureCommands(this.executor)
  private readonly emulation = new AgentBrowserEmulationCommands(this.executor)
  private readonly storage = new AgentBrowserStorageCommands(this.executor)
  private readonly network = new AgentBrowserNetworkCommands(this.executor)
  private readonly dialogs = new AgentBrowserDialogCommands(this.executor)
  private readonly pageView = new AgentBrowserPageViewCommands(this.executor)
  private readonly pageMenu = new AgentBrowserPageMenuCommands(this.executor)
  private readonly passthrough = new AgentBrowserPassthroughCommands(this.executor)

  goto(...args: Parameters<AgentBrowserNavigationCommands['goto']>) {
    return this.navigation.goto(...args)
  }

  back(...args: Parameters<AgentBrowserNavigationCommands['back']>) {
    return this.navigation.back(...args)
  }

  forward(...args: Parameters<AgentBrowserNavigationCommands['forward']>) {
    return this.navigation.forward(...args)
  }

  stop(...args: Parameters<AgentBrowserNavigationCommands['stop']>) {
    return this.navigation.stop(...args)
  }

  reload(...args: Parameters<AgentBrowserNavigationCommands['reload']>) {
    return this.navigation.reload(...args)
  }

  click(...args: Parameters<AgentBrowserElementCommands['click']>) {
    return this.elements.click(...args)
  }

  dblclick(...args: Parameters<AgentBrowserElementCommands['dblclick']>) {
    return this.elements.dblclick(...args)
  }

  hover(...args: Parameters<AgentBrowserElementCommands['hover']>) {
    return this.elements.hover(...args)
  }

  drag(...args: Parameters<AgentBrowserElementCommands['drag']>) {
    return this.elements.drag(...args)
  }

  focus(...args: Parameters<AgentBrowserElementCommands['focus']>) {
    return this.elements.focus(...args)
  }

  fill(...args: Parameters<AgentBrowserElementCommands['fill']>) {
    return this.elements.fill(...args)
  }

  clear(...args: Parameters<AgentBrowserElementCommands['clear']>) {
    return this.elements.clear(...args)
  }

  select(...args: Parameters<AgentBrowserElementCommands['select']>) {
    return this.elements.select(...args)
  }

  selectAll(...args: Parameters<AgentBrowserElementCommands['selectAll']>) {
    return this.elements.selectAll(...args)
  }

  check(...args: Parameters<AgentBrowserElementCommands['check']>) {
    return this.elements.check(...args)
  }

  scroll(...args: Parameters<AgentBrowserElementCommands['scroll']>) {
    return this.elements.scroll(...args)
  }

  scrollIntoView(...args: Parameters<AgentBrowserElementCommands['scrollIntoView']>) {
    return this.elements.scrollIntoView(...args)
  }

  highlight(...args: Parameters<AgentBrowserElementCommands['highlight']>) {
    return this.elements.highlight(...args)
  }

  find(...args: Parameters<AgentBrowserElementCommands['find']>) {
    return this.elements.find(...args)
  }

  mouseMove(...args: Parameters<AgentBrowserPointerCommands['mouseMove']>) {
    return this.pointer.mouseMove(...args)
  }

  mouseDown(...args: Parameters<AgentBrowserPointerCommands['mouseDown']>) {
    return this.pointer.mouseDown(...args)
  }

  mouseUp(...args: Parameters<AgentBrowserPointerCommands['mouseUp']>) {
    return this.pointer.mouseUp(...args)
  }

  mouseWheel(...args: Parameters<AgentBrowserPointerCommands['mouseWheel']>) {
    return this.pointer.mouseWheel(...args)
  }

  mouseClick(...args: Parameters<AgentBrowserMouseClickCommands['mouseClick']>) {
    return this.mouseClicks.mouseClick(...args)
  }

  keypress(...args: Parameters<AgentBrowserKeyCommands['keypress']>) {
    return this.keys.keypress(...args)
  }

  type(...args: Parameters<AgentBrowserKeyCommands['type']>) {
    return this.keys.type(...args)
  }

  keyboardInsertText(...args: Parameters<AgentBrowserKeyCommands['keyboardInsertText']>) {
    return this.keys.keyboardInsertText(...args)
  }

  upload(...args: Parameters<AgentBrowserFileCommands['upload']>) {
    return this.files.upload(...args)
  }

  download(...args: Parameters<AgentBrowserFileCommands['download']>) {
    return this.files.download(...args)
  }

  dropFiles(...args: Parameters<AgentBrowserFileCommands['dropFiles']>) {
    return this.files.dropFiles(...args)
  }

  snapshot(...args: Parameters<AgentBrowserPageReadCommands['snapshot']>) {
    return this.pageRead.snapshot(...args)
  }

  get(...args: Parameters<AgentBrowserPageReadCommands['get']>) {
    return this.pageRead.get(...args)
  }

  is(...args: Parameters<AgentBrowserPageReadCommands['is']>) {
    return this.pageRead.is(...args)
  }

  wait(...args: Parameters<AgentBrowserPageReadCommands['wait']>) {
    return this.pageRead.wait(...args)
  }

  screenshot(...args: Parameters<AgentBrowserCaptureCommands['screenshot']>) {
    return this.capture.screenshot(...args)
  }

  fullPageScreenshot(...args: Parameters<AgentBrowserCaptureCommands['fullPageScreenshot']>) {
    return this.capture.fullPageScreenshot(...args)
  }

  evaluate(...args: Parameters<AgentBrowserCaptureCommands['evaluate']>) {
    return this.capture.evaluate(...args)
  }

  pdf(...args: Parameters<AgentBrowserCaptureCommands['pdf']>) {
    return this.capture.pdf(...args)
  }

  setViewport(...args: Parameters<AgentBrowserEmulationCommands['setViewport']>) {
    return this.emulation.setViewport(...args)
  }

  resetViewport(...args: Parameters<AgentBrowserEmulationCommands['resetViewport']>) {
    return this.emulation.resetViewport(...args)
  }

  setGeolocation(...args: Parameters<AgentBrowserEmulationCommands['setGeolocation']>) {
    return this.emulation.setGeolocation(...args)
  }

  setDevice(...args: Parameters<AgentBrowserEmulationCommands['setDevice']>) {
    return this.emulation.setDevice(...args)
  }

  setOffline(...args: Parameters<AgentBrowserEmulationCommands['setOffline']>) {
    return this.emulation.setOffline(...args)
  }

  setHeaders(...args: Parameters<AgentBrowserEmulationCommands['setHeaders']>) {
    return this.emulation.setHeaders(...args)
  }

  setCredentials(...args: Parameters<AgentBrowserEmulationCommands['setCredentials']>) {
    return this.emulation.setCredentials(...args)
  }

  setMedia(...args: Parameters<AgentBrowserEmulationCommands['setMedia']>) {
    return this.emulation.setMedia(...args)
  }

  cookieGet(...args: Parameters<AgentBrowserStorageCommands['cookieGet']>) {
    return this.storage.cookieGet(...args)
  }

  cookieSet(...args: Parameters<AgentBrowserStorageCommands['cookieSet']>) {
    return this.storage.cookieSet(...args)
  }

  cookieDelete(...args: Parameters<AgentBrowserStorageCommands['cookieDelete']>) {
    return this.storage.cookieDelete(...args)
  }

  storageLocalGet(...args: Parameters<AgentBrowserStorageCommands['storageLocalGet']>) {
    return this.storage.storageLocalGet(...args)
  }

  storageLocalSet(...args: Parameters<AgentBrowserStorageCommands['storageLocalSet']>) {
    return this.storage.storageLocalSet(...args)
  }

  storageLocalClear(...args: Parameters<AgentBrowserStorageCommands['storageLocalClear']>) {
    return this.storage.storageLocalClear(...args)
  }

  storageSessionGet(...args: Parameters<AgentBrowserStorageCommands['storageSessionGet']>) {
    return this.storage.storageSessionGet(...args)
  }

  storageSessionSet(...args: Parameters<AgentBrowserStorageCommands['storageSessionSet']>) {
    return this.storage.storageSessionSet(...args)
  }

  storageSessionClear(...args: Parameters<AgentBrowserStorageCommands['storageSessionClear']>) {
    return this.storage.storageSessionClear(...args)
  }

  clipboardRead(...args: Parameters<AgentBrowserStorageCommands['clipboardRead']>) {
    return this.storage.clipboardRead(...args)
  }

  clipboardWrite(...args: Parameters<AgentBrowserStorageCommands['clipboardWrite']>) {
    return this.storage.clipboardWrite(...args)
  }

  interceptEnable(...args: Parameters<AgentBrowserNetworkCommands['interceptEnable']>) {
    return this.network.interceptEnable(...args)
  }

  interceptDisable(...args: Parameters<AgentBrowserNetworkCommands['interceptDisable']>) {
    return this.network.interceptDisable(...args)
  }

  interceptList(...args: Parameters<AgentBrowserNetworkCommands['interceptList']>) {
    return this.network.interceptList(...args)
  }

  captureStart(...args: Parameters<AgentBrowserNetworkCommands['captureStart']>) {
    return this.network.captureStart(...args)
  }

  captureStop(...args: Parameters<AgentBrowserNetworkCommands['captureStop']>) {
    return this.network.captureStop(...args)
  }

  consoleLog(...args: Parameters<AgentBrowserNetworkCommands['consoleLog']>) {
    return this.network.consoleLog(...args)
  }

  networkLog(...args: Parameters<AgentBrowserNetworkCommands['networkLog']>) {
    return this.network.networkLog(...args)
  }

  dialogAccept(...args: Parameters<AgentBrowserDialogCommands['dialogAccept']>) {
    return this.dialogs.dialogAccept(...args)
  }

  dialogDismiss(...args: Parameters<AgentBrowserDialogCommands['dialogDismiss']>) {
    return this.dialogs.dialogDismiss(...args)
  }

  zoom(...args: Parameters<AgentBrowserPageViewCommands['zoom']>) {
    return this.pageView.zoom(...args)
  }

  siteDisplay(...args: Parameters<AgentBrowserPageViewCommands['siteDisplay']>) {
    return this.pageView.siteDisplay(...args)
  }

  setSiteColorScheme(...args: Parameters<AgentBrowserPageViewCommands['setSiteColorScheme']>) {
    return this.pageView.setSiteColorScheme(...args)
  }

  setSiteFitWidth(...args: Parameters<AgentBrowserPageViewCommands['setSiteFitWidth']>) {
    return this.pageView.setSiteFitWidth(...args)
  }

  findInPage(...args: Parameters<AgentBrowserPageViewCommands['findInPage']>) {
    return this.pageView.findInPage(...args)
  }

  stopFindInPage(...args: Parameters<AgentBrowserPageViewCommands['stopFindInPage']>) {
    return this.pageView.stopFindInPage(...args)
  }

  setAudioMuted(...args: Parameters<AgentBrowserPageViewCommands['setAudioMuted']>) {
    return this.pageView.setAudioMuted(...args)
  }

  replaceMisspelling(...args: Parameters<AgentBrowserPageMenuCommands['replaceMisspelling']>) {
    return this.pageMenu.replaceMisspelling(...args)
  }

  addWordToDictionary(...args: Parameters<AgentBrowserPageMenuCommands['addWordToDictionary']>) {
    return this.pageMenu.addWordToDictionary(...args)
  }

  saveImage(...args: Parameters<AgentBrowserPageMenuCommands['saveImage']>) {
    return this.pageMenu.saveImage(...args)
  }

  readImage(...args: Parameters<AgentBrowserPageMenuCommands['readImage']>) {
    return this.pageMenu.readImage(...args)
  }

  exec(...args: Parameters<AgentBrowserPassthroughCommands['exec']>) {
    return this.passthrough.exec(...args)
  }
}
