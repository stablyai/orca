import { compileFunction } from 'node:vm'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import type { BrowserEvalResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { BrowserError, guardedBrowserEvalUnsupported } from '../../browser-error'
import { browserExpectedUrlMismatchError } from '../input/browser-expected-page-url'

export type GuardedBrowserEvalParams = {
  browserPageId: string
  expectedProfileId: string
  expectedUrl: string
  expression: string
}

type GuardedEvalTarget = {
  browserPageId: string
  webContentsId: number
  profileId: string | null
  urls: readonly string[]
}

type GuardedEvalHost = {
  webContentsId: number
  readTarget(): GuardedEvalTarget
  send(method: string, params: Record<string, unknown>): Promise<unknown>
  assertCanDispatch?(): void
  signal?: AbortSignal
}

const MainFrame = lazyZodSchema(() =>
  z.object({ frameTree: z.object({ frame: z.object({ id: z.string(), loaderId: z.string() }) }) })
)
const DocumentRoot = lazyZodSchema(() =>
  z.object({ root: z.object({ nodeType: z.literal(9), backendNodeId: z.number() }) })
)
const DocumentObject = lazyZodSchema(() => z.object({ object: z.object({ objectId: z.string() }) }))
const EvalReply = lazyZodSchema(() =>
  z.object({
    result: z.object({ value: z.unknown().optional() }),
    exceptionDetails: z
      .object({
        text: z.string(),
        exception: z.object({ description: z.string().optional() }).optional()
      })
      .optional()
  })
)

function evaluationFunction(expression: string): string {
  let body = `return (\n${expression}\n)`
  try {
    compileFunction(body)
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
    body = expression
    compileFunction(body)
  }
  // A validated function body cannot escape the wrapper. The page's eval global can be replaced.
  return `async function(expectedUrl) {
    if (this !== document || this.defaultView !== top) return { __proto__: null, contextChanged: true };
    const actualUrl = location.href;
    if (actualUrl !== expectedUrl) return { __proto__: null, actualUrl };
    const value = await (function() {
${body}
    })();
    // CDP loses special numeric values inside an object serialized by value.
    if (typeof value === 'bigint') return { __proto__: null, value: value + 'n' };
    if (typeof value === 'number') {
      return { __proto__: null, value: value === 0 && 1 / value < 0 ? '-0' : '' + value };
    }
    return { __proto__: null, value };
  }`
}

export class GuardedBrowserEvaluation {
  private mayHaveStarted = false

  constructor(private readonly params: GuardedBrowserEvalParams) {}

  async run(host: GuardedEvalHost): Promise<BrowserEvalResult> {
    const { browserPageId, expression } = this.params
    const expectedUrl = new URL(this.params.expectedUrl).href
    const send = (method: string, params: Record<string, unknown>) => {
      throwIfSignalAborted(host.signal)
      return waitForPromiseWithSignal(host.send(method, params), host.signal)
    }
    this.assertTarget(host, expectedUrl)
    const functionDeclaration = evaluationFunction(expression)
    const before = MainFrame.parse(await send('Page.getFrameTree', {})).frameTree.frame
    const { root } = DocumentRoot.parse(await send('DOM.getDocument', { depth: 0 }))
    throwIfSignalAborted(host.signal)
    // Release the handle even when cancellation wins the race with DOM.resolveNode.
    const resolving = host
      .send('DOM.resolveNode', { backendNodeId: root.backendNodeId })
      .then((reply) => DocumentObject.parse(reply).object.objectId)
    try {
      const objectId = await waitForPromiseWithSignal(resolving, host.signal)
      const after = MainFrame.parse(await send('Page.getFrameTree', {})).frameTree.frame
      this.assertTarget(host, expectedUrl)
      if (!before.loaderId || before.loaderId !== after.loaderId || before.id !== after.id) {
        throw this.documentChanged()
      }
      throwIfSignalAborted(host.signal)
      host.assertCanDispatch?.()
      this.mayHaveStarted = true
      const reply = EvalReply.parse(
        await send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration,
          arguments: [{ value: expectedUrl }],
          returnByValue: true,
          awaitPromise: true
        })
      )
      if (reply.exceptionDetails) {
        const { exception, text } = reply.exceptionDetails
        throw new BrowserError('browser_eval_error', exception?.description ?? text)
      }
      const envelope = reply.result.value
      if (!isRecord(envelope)) {
        throw new BrowserError(
          'browser_eval_error',
          'The browser returned an invalid evaluation result.'
        )
      }
      if (typeof envelope.actualUrl === 'string' || envelope.contextChanged === true) {
        this.mayHaveStarted = false
        if (typeof envelope.actualUrl === 'string') {
          throw this.urlMismatch(expectedUrl, envelope.actualUrl)
        }
        throw this.documentChanged()
      }
      const current = host.readTarget()
      if (current.browserPageId !== browserPageId || current.webContentsId !== host.webContentsId) {
        throw this.documentChanged()
      }
      const { value } = envelope
      return {
        result:
          value === undefined
            ? ''
            : typeof value === 'object' && value !== null
              ? JSON.stringify(value)
              : String(value),
        origin: redactKagiSessionToken(expectedUrl)
      }
    } finally {
      void resolving
        .then((id) => host.send('Runtime.releaseObject', { objectId: id }))
        .catch(() => {})
    }
  }

  failure(error: unknown): BrowserError {
    const data = error instanceof BrowserError && isRecord(error.data) ? error.data : {}
    return new BrowserError(
      error instanceof BrowserError ? error.code : 'browser_eval_error',
      error instanceof Error ? error.message : 'Guarded browser evaluation failed.',
      { ...data, mayHaveStarted: this.mayHaveStarted }
    )
  }

  private assertTarget(host: GuardedEvalHost, expectedUrl: string): void {
    const { browserPageId, expectedProfileId } = this.params
    const current = host.readTarget()
    if (current.browserPageId !== browserPageId || current.webContentsId !== host.webContentsId) {
      throw this.documentChanged()
    }
    if (current.profileId === null) {
      throw guardedBrowserEvalUnsupported()
    }
    if (current.profileId !== expectedProfileId) {
      throw new BrowserError(
        'browser_expected_profile_mismatch',
        'The browser page uses a different profile than the one requested.',
        { browserPageId, expectedProfileId, actualProfileId: current.profileId }
      )
    }
    const actualUrl = current.urls.find((url) => url !== expectedUrl)
    if (actualUrl !== undefined) {
      throw this.urlMismatch(expectedUrl, actualUrl)
    }
    if (current.urls.length !== 1) {
      throw this.documentChanged()
    }
  }

  private documentChanged(): BrowserError {
    return new BrowserError(
      'browser_eval_document_changed',
      'The browser document changed during the guarded request.',
      {
        browserPageId: this.params.browserPageId
      }
    )
  }

  private urlMismatch(expectedUrl: string, actualUrl: string): BrowserError {
    return browserExpectedUrlMismatchError({
      expectedUrl,
      actualUrl,
      browserPageId: this.params.browserPageId,
      mayHaveStarted: false
    })
  }
}
