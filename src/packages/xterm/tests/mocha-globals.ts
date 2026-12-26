import { afterAll, beforeAll, it as vitestIt } from 'vitest'

type MochaContext = { timeout: (ms: number) => void }
type MochaTest = (this: MochaContext, done?: (error?: unknown) => void) => unknown

/** Runs a mocha test under Vitest: `done` callbacks become promises, and `this.timeout` is ignored. */
function adapt(test: MochaTest): () => unknown {
  const context: MochaContext = { timeout: () => {} }
  if (test.length === 0) {
    return () => test.call(context)
  }
  return () =>
    new Promise<void>((resolve, reject) => {
      test.call(context, (error) => (error ? reject(error) : resolve()))
    })
}

const mochaIt = Object.assign((name: string, test: MochaTest) => vitestIt(name, adapt(test)), {
  skip: (name: string) => vitestIt.skip(name, () => {})
})

Object.assign(globalThis, { it: mochaIt, before: beforeAll, after: afterAll })
