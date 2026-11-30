// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll } from 'vitest'

let bundleRoot = ''

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-journal-sql-worker-'))
  await build({
    entryPoints: [
      resolve('src/main/native-chat/agent-session-journal/journal-sql-worker-entry.ts'),
      resolve('src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts')
    ],
    outdir: bundleRoot,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'pause-claimed-retirement-in-test-writer',
        setup(bundle) {
          bundle.onLoad({ filter: /journal-writer-store-effect\.ts$/ }, ({ path }) => {
            const source = readFileSync(path, 'utf8')
            const claim = 'commitAgentSessionPublicationFence(input.command.writerFence)'
            if (!source.includes(claim)) {
              throw new Error('Could not locate the journal publication cut')
            }
            return {
              loader: 'ts',
              contents: source.replace(
                claim,
                `${claim}
              const gate = input.command.testRetirementClaimGate
              if (gate instanceof Int32Array) {
                Atomics.store(gate, 0, 1)
                Atomics.notify(gate, 0)
                if (Atomics.wait(gate, 1, 0, 10000) === 'timed-out') {
                  throw new Error('The fixture did not release the claimed close')
                }
              }
            `
              )
            }
          })
        }
      }
    ],
    logLevel: 'silent'
  })
})
afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

export const journalSqlWorkerPath = (): string => join(bundleRoot, 'journal-sql-worker-entry.js')
export const journalSqlReaderPath = (): string => join(bundleRoot, 'journal-sql-reader-entry.js')
