import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup
} from '../testing/agent-browser-bridge-test-harness'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  answerBrowserJavaScriptDialog,
  installBrowserJavaScriptDialogs
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'

vi.mock('electron', () => ({
  app: { getPath: () => '/app', getAppPath: () => '/project', isPackaged: false },
  webContents: { fromId: () => null }
}))

const PAGE = 'page-1'
const PROFILE = 'profile-a'
const URL = 'https://example.test/form'

describe('guarded eval interrupted by a page dialog', () => {
  it.each([
    { pauseAt: 'DOM.resolveNode', mayHaveStarted: false },
    { pauseAt: 'Runtime.callFunctionOn', mayHaveStarted: true }
  ])(
    'reports mayHaveStarted=$mayHaveStarted during $pauseAt',
    async ({ pauseAt, mayHaveStarted }) => {
      const contents = mockWebContents(100, URL)
      const events = new EventEmitter()
      const guest = Object.assign(events, contents, {
        on: events.on,
        removeListener: events.removeListener
      })
      const bridge = new AgentBrowserBridge(mockBrowserManager(new Map([[PAGE, contents.id]])))
      overrideBridgeWebContentsLookup(
        bridge,
        vi.fn(() => guest)
      )
      using _profile = vi
        .spyOn(browserSessionRegistry, 'profileIdForSession')
        .mockReturnValue(PROFILE)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The test provides the guest dialog event emitter and debugger methods.
      installBrowserJavaScriptDialogs(guest as unknown as Electron.WebContents, () => null)

      const paused = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const released = Promise.withResolvers<void>()
      let submissions = 0
      contents.debugger.sendCommand.mockImplementation(async (method) => {
        if (method === 'Runtime.callFunctionOn') {
          submissions++
        }
        if (method === pauseAt) {
          paused.resolve()
          await resume.promise
        }
        switch (method) {
          case 'Page.getFrameTree':
            return { frameTree: { frame: { id: 'frame-1', loaderId: 'loader-1' } } }
          case 'DOM.getDocument':
            return { root: { nodeType: 9, backendNodeId: 1 } }
          case 'DOM.resolveNode':
            return { object: { objectId: 'document-1' } }
          case 'Runtime.callFunctionOn':
            return { result: { value: { value: 'synthetic' } } }
          case 'Runtime.releaseObject':
            released.resolve()
            return {}
          default:
            throw new Error(`Unexpected CDP command: ${method}`)
        }
      })

      const evaluation = bridge.evaluateGuarded({
        browserPageId: PAGE,
        expectedProfileId: PROFILE,
        expectedUrl: URL,
        expression: 'document.title'
      })
      const refusal = expect(evaluation).rejects.toMatchObject({
        code: 'browser_dialog_opened',
        data: { mayHaveStarted }
      })
      try {
        await Promise.race([paused.promise, evaluation])
        events.emit(
          '-run-dialog',
          { dialogType: 'alert', messageText: 'Synthetic dialog' },
          () => {}
        )
        await refusal
      } finally {
        answerBrowserJavaScriptDialog(contents.id, { accept: false, promptText: '' })
        resume.resolve()
      }
      await released.promise
      expect(submissions).toBe(mayHaveStarted ? 1 : 0)
    }
  )
})
