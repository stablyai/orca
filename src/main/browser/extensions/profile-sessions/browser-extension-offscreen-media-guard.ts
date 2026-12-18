import { installBrowserExtensionOffscreenMediaStub } from '../../../../preload/browser/extensions/documents/browser-extension-offscreen-media-stub'
import { getBrowserExtensionProfileIdForSession } from '../api-runtime/browser-extension-api-host'

const STUB_SOURCE = `(${installBrowserExtensionOffscreenMediaStub.toString()})()`
// Why iframes only: the stub is for documents; other targets (workers) are left unattached.
const FRAME_TARGETS = [{ type: 'iframe' }, { exclude: true }]

/**
 * Electron hosts an extension's offscreen document with a delegate that CHECK-fails the whole app
 * on any camera or microphone permission check (no extension can hold audioCapture), so every
 * document in it, cross-site iframes included, gets the stub before its own scripts run.
 */
export function guardBrowserExtensionOffscreenDocumentMedia(contents: Electron.WebContents): void {
  // Why 'remote': Electron gives offscreen documents no other type; background pages have their own.
  if (
    contents.getType() !== 'remote' ||
    !getBrowserExtensionProfileIdForSession(contents.session)
  ) {
    return
  }
  const cdp = contents.debugger
  try {
    cdp.attach('1.3')
  } catch {
    return
  }
  const guardTarget = async (sessionId?: string): Promise<void> => {
    try {
      // Why enable first: Chromium applies new-document scripts only while the Page domain is on.
      await cdp.sendCommand('Page.enable', {}, sessionId)
      await cdp.sendCommand(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: STUB_SOURCE, runImmediately: true },
        sessionId
      )
      await cdp.sendCommand(
        'Target.setAutoAttach',
        { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: FRAME_TARGETS },
        sessionId
      )
    } catch {
      // The document or iframe is already gone.
    } finally {
      if (sessionId) {
        // A paused iframe never loads, so resume it whether or not the stub went in.
        void cdp.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {})
      }
    }
  }
  cdp.on('message', (_event, method, params: { sessionId?: string }) => {
    if (method === 'Target.attachedToTarget' && params.sessionId) {
      void guardTarget(params.sessionId)
    }
  })
  void guardTarget()
}
