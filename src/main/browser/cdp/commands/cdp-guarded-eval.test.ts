import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { GuardedBrowserEvaluation } from './cdp-guarded-eval'

const URL = 'https://example.test/form?mode=edit#details'
const PAGE = 'page-1'

function documentContext() {
  const top = {}
  return createContext({
    document: { defaultView: top },
    top,
    location: { href: URL },
    runs: 0,
    eval() {
      throw new Error('Fixture page replaced eval')
    }
  })
}

function fixture() {
  const initialDocument = documentContext()
  const live = {
    profile: 'profile-a',
    webContentsId: 1,
    loaderId: 'loader-1',
    context: initialDocument
  }
  let documentHandle: typeof initialDocument | undefined
  let beforeCall = () => {}
  const evaluation = new GuardedBrowserEvaluation({
    browserPageId: PAGE,
    expectedProfileId: 'profile-a',
    expectedUrl: URL,
    expression: '++globalThis.runs, document.defaultView === top'
  })
  const run = () =>
    evaluation
      .run({
        webContentsId: live.webContentsId,
        readTarget: () => ({
          browserPageId: PAGE,
          webContentsId: live.webContentsId,
          profileId: live.profile,
          urls: [live.context.location.href]
        }),
        send: async (method, params) => {
          if (method === 'Page.getFrameTree') {
            return { frameTree: { frame: { id: 'frame-1', loaderId: live.loaderId } } }
          }
          if (method === 'DOM.getDocument') {
            return { root: { nodeType: 9, backendNodeId: 1 } }
          }
          if (method === 'DOM.resolveNode') {
            documentHandle = live.context
            return { object: { objectId: 'document-1' } }
          }
          if (method === 'Runtime.releaseObject') {
            return {}
          }
          if (
            method !== 'Runtime.callFunctionOn' ||
            params.objectId !== 'document-1' ||
            !documentHandle
          ) {
            throw new Error('A document handle is required')
          }
          beforeCall()
          if (live.context !== documentHandle) {
            throw new Error('The document handle no longer exists')
          }
          const declaration = params.functionDeclaration
          documentHandle.callArguments = params.arguments
          const value = await runInContext(
            `(${String(declaration)}).call(document, ...callArguments.map(({ value }) => value))`,
            documentHandle
          )
          return { result: { value } }
        }
      })
      .catch((error: unknown) => {
        throw evaluation.failure(error)
      })
  return {
    live,
    initialDocument,
    run,
    beforeCall: (fn: () => void) => {
      beforeCall = fn
    }
  }
}

describe('profile-bound evaluation', () => {
  it('runs in the intended profile and refuses a replacement profile at the same page and URL', async () => {
    const intended = fixture()
    await expect(intended.run()).resolves.toEqual({ result: 'true', origin: URL })
    expect(intended.initialDocument.runs).toBe(1)

    const replacement = fixture()
    replacement.live.profile = 'profile-b'
    replacement.live.webContentsId = 2
    replacement.live.context = documentContext()
    await expect(replacement.run()).rejects.toMatchObject({
      code: 'browser_expected_profile_mismatch',
      data: {
        browserPageId: PAGE,
        expectedProfileId: 'profile-a',
        actualProfileId: 'profile-b',
        mayHaveStarted: false
      }
    })
    expect(replacement.live.context.runs).toBe(0)
  })

  it('refuses a same-document URL change at dispatch before invoking the expression', async () => {
    const page = fixture()
    page.beforeCall(() => {
      page.live.context.location.href = URL.replace('#details', '#other')
    })
    await expect(page.run()).rejects.toMatchObject({
      code: 'browser_expected_url_mismatch',
      data: { actualUrl: URL.replace('#details', '#other'), mayHaveStarted: false }
    })
    expect(page.initialDocument.runs).toBe(0)
  })

  it('does not retarget a document handle if the main document is replaced at dispatch', async () => {
    const page = fixture()
    page.beforeCall(() => {
      page.live.loaderId = 'loader-2'
      page.live.context = documentContext()
    })
    await expect(page.run()).rejects.toMatchObject({
      code: 'browser_eval_error',
      data: { mayHaveStarted: true }
    })
    expect(page.live.context.runs).toBe(0)
    expect(page.initialDocument.runs).toBe(0)
  })

  it('reports possible execution when the script ran and the page was replaced before the reply', async () => {
    const page = fixture()
    Object.defineProperty(page.initialDocument, 'runs', {
      get: () => 0,
      set: () => {
        page.live.webContentsId = 2
      }
    })
    await expect(page.run()).rejects.toMatchObject({
      code: 'browser_eval_document_changed',
      data: { mayHaveStarted: true }
    })
    expect(page.live.webContentsId).toBe(2)
  })
})
