import { BROWSER_EXTENSION_METHODS } from './browser-extension-rpc-methods'
import { resolveViewerClipboardCapture } from '../../../../browser/guest-lifecycle/input/browser-streamed-clipboard-rpc'
import { getBrowserClickReceipts } from '../../../browser/clicks/browser-click-receipts'
import { notShared, defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  BrowserTarget,
  ExpectUrlBrowserTarget
} from '../../../../../shared/rpc-contract/rpc-param-primitives'
import {
  Check,
  Click,
  ClickReceipt,
  Drag,
  Element,
  Eval,
  Exec,
  Find,
  FullScreenshot,
  Get,
  Goto,
  Highlight,
  Is,
  Keypress,
  LimitParam,
  Scroll,
  Select,
  SelectorPath,
  TabCurrent,
  TabList,
  TabShow,
  TabSwitch,
  Upload,
  Wait
} from '../../../../../shared/rpc-contract/browser/browser-params'
import * as browserObservationParams from '../../../../../shared/rpc-contract/browser/browser-observation-params'
import { BROWSER_TEXT_METHODS } from './browser-text-rpc-methods'
import { BROWSER_PAGE_LOAD_METHODS } from './browser-page-load-rpc-methods'
import { BROWSER_PAGE_FIND_METHODS } from './browser-page-find-rpc-methods'
import { BROWSER_PAGE_MENU_METHODS } from './browser-page-menu-rpc-methods'
import { BROWSER_PROFILE_METHODS } from './browser-profile-rpc-methods'
import { CertificateProceed } from '../../../../../shared/rpc-contract/browser/browser-core-params'
import { BROWSER_TAB_LIFECYCLE_METHODS } from './browser-tab-lifecycle-rpc-methods'

export const BROWSER_CORE_METHODS = [
  defineMethod({
    name: 'browser.snapshot',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: browserObservationParams.Snapshot,
    handler: async (params, { runtime }) => runtime.browserSnapshot(params)
  }),
  defineMethod({
    name: 'browser.click',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Click,
    handler: async (params, { runtime }) => runtime.browserClick(params)
  }),
  defineMethod({
    name: 'browser.clickReceipt',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ClickReceipt,
    handler: async ({ requestId }, { runtime, caller, orchestrationCompatibilityEvidence }) =>
      getBrowserClickReceipts(runtime).show(
        { identity: caller, evidence: orchestrationCompatibilityEvidence },
        requestId
      )
  }),
  defineMethod({
    name: 'browser.goto',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: Goto,
    handler: async (params, ctx) => ctx.runtime.browserGoto(params, ctx)
  }),
  defineMethod({
    name: 'browser.certificate.proceed',
    ...notShared('workspace'),
    // Gated on browser.certificate-trust.v1; older hosts refuse it here, which the phone treats as unavailable.
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: CertificateProceed,
    handler: async (params, { runtime }) => runtime.browserProceedCertificate(params)
  }),
  ...BROWSER_TEXT_METHODS,
  defineMethod({
    name: 'browser.select',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Select,
    handler: async (params, { runtime }) => runtime.browserSelect(params)
  }),
  defineMethod({
    name: 'browser.scroll',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Scroll,
    handler: async (params, { runtime }) => runtime.browserScroll(params)
  }),
  defineMethod({
    name: 'browser.back',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: ExpectUrlBrowserTarget,
    handler: async (params, { runtime }) => runtime.browserBack(params)
  }),
  ...BROWSER_PAGE_LOAD_METHODS,
  ...BROWSER_PAGE_FIND_METHODS,
  ...BROWSER_PAGE_MENU_METHODS,
  defineMethod({
    name: 'browser.screenshot',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: browserObservationParams.Screenshot,
    handler: async (params, { runtime }) => runtime.browserScreenshot(params)
  }),
  defineMethod({
    name: 'browser.eval',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Eval,
    handler: async (params, { runtime, signal }) => runtime.browserEval(params, signal)
  }),
  defineMethod({
    name: 'browser.tabList',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: TabList,
    handler: async (params, { runtime }) => runtime.browserTabList(params)
  }),
  defineMethod({
    name: 'browser.tabShow',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: TabShow,
    handler: async (params, { runtime }) => runtime.browserTabShow(params)
  }),
  defineMethod({
    name: 'browser.tabCurrent',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TabCurrent,
    handler: async (params, { runtime }) => runtime.browserTabCurrent(params)
  }),
  defineMethod({
    name: 'browser.tabAnnotations',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserTabAnnotations(params)
  }),
  defineLayoutWriteMethod({
    name: 'browser.tabSwitch',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'unfocusedInOwnList' } },
    params: TabSwitch,
    handler: async (params, { runtime }) => runtime.browserTabSwitch(params)
  }),
  ...BROWSER_TAB_LIFECYCLE_METHODS,
  ...BROWSER_PROFILE_METHODS,
  ...BROWSER_EXTENSION_METHODS,
  defineMethod({
    name: 'browser.hover',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Element,
    handler: async (params, { runtime }) => runtime.browserHover(params)
  }),
  defineMethod({
    name: 'browser.drag',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Drag,
    handler: async (params, { runtime }) => runtime.browserDrag(params)
  }),
  defineMethod({
    name: 'browser.upload',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Upload,
    handler: async (params, { runtime }) => runtime.browserUpload(params)
  }),
  defineMethod({
    name: 'browser.wait',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Wait,
    handler: async (params, { runtime }) => runtime.browserWait(params)
  }),
  defineMethod({
    name: 'browser.check',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Check,
    handler: async (params, { runtime }) => runtime.browserCheck(params)
  }),
  defineMethod({
    name: 'browser.focus',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Element,
    handler: async (params, { runtime }) => runtime.browserFocus(params)
  }),
  defineMethod({
    name: 'browser.clear',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Element,
    handler: async (params, { runtime }) => runtime.browserClear(params)
  }),
  defineMethod({
    name: 'browser.selectAll',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Element,
    handler: async (params, { runtime }) => runtime.browserSelectAll(params)
  }),
  defineMethod({
    name: 'browser.keypress',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: Keypress,
    handler: async (params, { runtime, caller }) =>
      runtime.browserKeypress({
        ...params,
        captureClipboard: resolveViewerClipboardCapture(params, caller)
      })
  }),
  defineMethod({
    name: 'browser.pdf',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserPdf(params)
  }),
  defineMethod({
    name: 'browser.fullScreenshot',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: FullScreenshot,
    handler: async (params, { runtime }) => runtime.browserFullScreenshot(params)
  }),
  defineMethod({
    name: 'browser.dblclick',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Element,
    handler: async (params, { runtime }) => runtime.browserDblclick(params)
  }),
  defineMethod({
    name: 'browser.forward',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' }
    },
    params: ExpectUrlBrowserTarget,
    handler: async (params, { runtime }) => runtime.browserForward(params)
  }),
  defineMethod({
    name: 'browser.scrollIntoView',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Element,
    handler: async (params, { runtime }) => runtime.browserScrollIntoView(params)
  }),
  defineMethod({
    name: 'browser.get',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Get,
    handler: async (params, { runtime }) => runtime.browserGet(params)
  }),
  defineMethod({
    name: 'browser.is',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Is,
    handler: async (params, { runtime }) => runtime.browserIs(params)
  }),
  defineMethod({
    name: 'browser.find',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Find,
    handler: async (params, { runtime }) => runtime.browserFind(params)
  }),
  defineMethod({
    name: 'browser.console',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: LimitParam,
    handler: async (params, { runtime }) => runtime.browserConsoleLog(params)
  }),
  defineMethod({
    name: 'browser.network',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: LimitParam,
    handler: async (params, { runtime }) => runtime.browserNetworkLog(params)
  }),
  defineMethod({
    name: 'browser.exec',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Exec,
    handler: async (params, { runtime }) => runtime.browserExec(params)
  }),
  defineMethod({
    name: 'browser.capture.start',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserCaptureStart(params)
  }),
  defineMethod({
    name: 'browser.capture.stop',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: BrowserTarget,
    handler: async (params, { runtime }) => runtime.browserCaptureStop(params)
  }),
  defineMethod({
    name: 'browser.download',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: SelectorPath,
    handler: async (params, { runtime }) => runtime.browserDownload(params)
  }),
  defineMethod({
    name: 'browser.highlight',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: Highlight,
    handler: async (params, { runtime }) => runtime.browserHighlight(params)
  })
]
