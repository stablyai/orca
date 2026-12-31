// Every browser method a workspace teammate can send, in exactly one bucket. A method missing here is
// refused for them, so a new one can't reach the owner's tabs or window without a decision; the owner
// never reads this. `CallerTabLists.browserListOf` resolves the list an `ownList` method is answered from.

/** `ownList`: tab rows or indexes, answered from the caller's own list alone (empty when it cannot
 *  be resolved), and the pages they open, filed into it (refused when it cannot); in a shared list
 *  (a worker workspace's, the owner's) `SHARED_LIST_BROWSER_METHODS` run as the owner's do.
 *  `ownComputer`: their own connection, or a page they name, as the host-window fence admits it.
 *  `refused`: never theirs. */
export const TEAMMATE_BROWSER_METHODS = {
  ownList: [
    'browser.tabCreate',
    'browser.openUrl',
    'browser.tabProfileClone',
    'browser.tabList',
    'browser.tabCurrent',
    'browser.tabSwitch',
    'browser.tabShow',
    'browser.tabProfileShow',
    'browser.tabAnnotations'
  ],
  ownComputer: [
    'browser.addWordToDictionary',
    'browser.back',
    'browser.capture.start',
    'browser.capture.stop',
    'browser.certificate.proceed',
    'browser.check',
    'browser.clear',
    'browser.click',
    'browser.clientHost.attach',
    'browser.clientHost.commandResult',
    'browser.clientHost.commandResultChunk',
    'browser.clientHost.fileChannel.abort',
    'browser.clientHost.fileChannel.begin',
    'browser.clientHost.fileChannel.read',
    'browser.clientHost.fileChannel.write',
    'browser.clientHost.pageMetadata',
    'browser.clientHost.requestResult',
    'browser.clientPage.initializationAction',
    'browser.clipboardRead',
    'browser.clipboardWrite',
    'browser.console',
    'browser.cookie.delete',
    'browser.cookie.get',
    'browser.cookie.set',
    'browser.dblclick',
    'browser.dialogAccept',
    'browser.dialogDismiss',
    'browser.download',
    'browser.downloadCopyStream',
    'browser.drag',
    'browser.dropFiles',
    'browser.eval',
    'browser.exec',
    'browser.fileChooserAnswer',
    'browser.fill',
    'browser.find',
    'browser.findInPage',
    'browser.focus',
    'browser.forward',
    'browser.fullScreenshot',
    'browser.geolocation',
    'browser.get',
    'browser.goto',
    'browser.grab.await',
    'browser.grab.cancel',
    'browser.grab.captureSelection',
    'browser.grab.extractHover',
    'browser.grab.navigate',
    'browser.grab.pickedPresent',
    'browser.grab.setMode',
    'browser.grab.viewportBridge',
    'browser.grab.watch',
    'browser.highlight',
    'browser.hover',
    'browser.intercept.disable',
    'browser.intercept.enable',
    'browser.intercept.list',
    'browser.is',
    'browser.keyboardInsertText',
    'browser.keypress',
    'browser.mouseClick',
    'browser.mouseDown',
    'browser.mouseMove',
    'browser.mouseUp',
    'browser.mouseWheel',
    'browser.network',
    'browser.pagePromptAnswer',
    'browser.pdf',
    'browser.readImage',
    'browser.readPrintPdf',
    'browser.releaseDownloadCopy',
    'browser.releasePrintPdf',
    'browser.reload',
    'browser.replaceMisspelling',
    'browser.saveImage',
    'browser.screencast.ack',
    'browser.screencast.unsubscribe',
    'browser.screencast',
    'browser.screenshot',
    'browser.scroll',
    'browser.scrollIntoView',
    'browser.select',
    'browser.selectAll',
    'browser.setAudioMuted',
    'browser.setCredentials',
    'browser.setDevice',
    'browser.setHeaders',
    'browser.setMedia',
    'browser.setOffline',
    'browser.setSiteColorScheme',
    'browser.setSiteFitWidth',
    'browser.siteDisplay',
    'browser.snapshot',
    'browser.stop',
    'browser.stopFindInPage',
    'browser.storage.local.clear',
    'browser.storage.local.get',
    'browser.storage.local.set',
    'browser.storage.session.clear',
    'browser.storage.session.get',
    'browser.storage.session.set',
    'browser.tabClose',
    'browser.tabSetProfile',
    'browser.type',
    'browser.upload',
    'browser.viewport',
    'browser.wait',
    'browser.zoom'
  ],
  refused: [
    'browser.extensionList',
    'browser.extensionReload',
    'browser.identity.get',
    'browser.identity.set',
    'browser.passwordLogin',
    'browser.passwordLogins',
    'browser.profileClearCookies',
    'browser.profileClearDefaultCookies',
    'browser.profileClearGoogleCookies',
    'browser.profileCookieRefreshSource',
    'browser.profileCreate',
    'browser.profileDelete',
    'browser.profileDetectBrowsers',
    'browser.profileImportFromBrowser',
    'browser.profileImportSitesFromBrowser',
    'browser.profileList',
    'browser.profileListSourceSites',
    'browser.profileRefreshCookies',
    'browser.profileSetDefault',
    'browser.screencast.reclaimForDesktop'
  ]
} as const satisfies Record<string, readonly `browser.${string}`[]>

/** The `ownList` methods a teammate runs as the owner does in a list they share with him: reads,
 *  and opening a page on their own computer. Switching moves the list's selection, which his
 *  window shows, so it stays in their own list; so does the host's current page (`tabCurrent`). */
const SHARED_LIST_BROWSER_METHODS: ReadonlySet<string> = new Set([
  'browser.tabCreate',
  'browser.tabList',
  'browser.tabShow',
  'browser.tabProfileShow',
  'browser.tabAnnotations'
])

/** Whether a teammate's browser call runs as the owner's in a shared list: a page read only with
 *  the page named, never the host's current one by default. */
export function runsInSharedList(methodName: string, params: unknown): boolean {
  if (!SHARED_LIST_BROWSER_METHODS.has(methodName)) {
    return false
  }
  const page =
    typeof params === 'object' && params !== null && 'page' in params ? params.page : undefined
  return methodName !== 'browser.tabAnnotations' || (typeof page === 'string' && page !== '')
}

export type TeammateBrowserBucket = keyof typeof TEAMMATE_BROWSER_METHODS

const BUCKET_OF = new Map<string, TeammateBrowserBucket>([
  ...TEAMMATE_BROWSER_METHODS.ownList.map((method) => [method, 'ownList'] as const),
  ...TEAMMATE_BROWSER_METHODS.ownComputer.map((method) => [method, 'ownComputer'] as const),
  ...TEAMMATE_BROWSER_METHODS.refused.map((method) => [method, 'refused'] as const)
])

/** A browser method's bucket for a teammate; any other method is none (not a browser method). */
export function teammateBrowserBucket(methodName: string): TeammateBrowserBucket | undefined {
  if (!methodName.startsWith('browser.')) {
    return undefined
  }
  return BUCKET_OF.get(methodName) ?? 'refused'
}
