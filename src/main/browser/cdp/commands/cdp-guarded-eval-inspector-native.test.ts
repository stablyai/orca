import { Session } from 'node:inspector/promises'
import { createContext } from 'node:vm'
import { expect, it } from 'vitest'
import { GuardedBrowserEvaluation } from './cdp-guarded-eval'

const URL = 'https://example.test/form?mode=edit#details'
const PAGE = 'page-1'

it('preserves numeric primitive results through CDP by-value serialization', async () => {
  const session = new Session()
  session.connect()
  try {
    const name = 'guarded-eval-serialization'
    let contextId: number | undefined
    session.on('Runtime.executionContextCreated', ({ params }) => {
      if (params.context.name === name) {
        contextId = params.context.id
      }
    })
    const top = {}
    const context = createContext(
      { top, document: { defaultView: top }, location: { href: URL }, runs: 0 },
      { name }
    )
    await session.post('Runtime.enable')
    const id = contextId
    if (id === undefined) {
      throw new Error('The fixture execution context was not registered')
    }

    const run = (expression: string) => {
      const evaluation = new GuardedBrowserEvaluation({
        browserPageId: PAGE,
        expectedProfileId: 'profile-a',
        expectedUrl: URL,
        expression
      })
      return evaluation
        .run({
          webContentsId: 1,
          readTarget: () => ({
            browserPageId: PAGE,
            webContentsId: 1,
            profileId: 'profile-a',
            urls: [URL]
          }),
          send: async (method, params) => {
            switch (method) {
              case 'Page.getFrameTree':
                return { frameTree: { frame: { id: 'frame-1', loaderId: 'loader-1' } } }
              case 'DOM.getDocument':
                return { root: { nodeType: 9, backendNodeId: 1 } }
              case 'DOM.resolveNode': {
                const { result } = await session.post('Runtime.evaluate', {
                  expression: 'document',
                  contextId: id
                })
                return { object: result }
              }
              default:
                return session.post(method, params)
            }
          }
        })
        .catch((error: unknown) => {
          throw evaluation.failure(error)
        })
    }

    for (const [expression, result] of [
      ['++globalThis.runs, NaN', 'NaN'],
      ['Infinity', 'Infinity'],
      ['-Infinity', '-Infinity'],
      ['-0', '-0'],
      ['1.25', '1.25'],
      ['Promise.resolve(1n)', '1n'],
      ['return -123456789012345678901n;', '-123456789012345678901n'],
      ['({value:NaN})', '{"value":null}']
    ]) {
      await expect(run(expression)).resolves.toEqual({ result, origin: URL })
    }
    expect(context.runs).toBe(1)
    await expect(run('({value:1n})')).rejects.toMatchObject({
      code: 'browser_eval_error',
      data: { mayHaveStarted: true }
    })
  } finally {
    session.disconnect()
  }
})
