import { setImmediate as yieldToHost } from 'node:timers/promises'
import { z } from 'zod'
import { GoogleSetupRunSchema, type GoogleSetupRun } from '../../shared/google/google-setup-run'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type GoogleSetupRunMap = Record<string, GoogleSetupRun>

const FileSchema = lazyZodSchema(() =>
  z.object({ runs: z.record(z.string(), GoogleSetupRunSchema).default({}) })
)

export function parseGoogleSetupRuns(raw: unknown): GoogleSetupRunMap {
  return FileSchema.parse(raw).runs
}

// Large profiles are parsed and validated one bot at a time, yielding between token batches.
export async function readLargeGoogleSetupRuns(text: string): Promise<GoogleSetupRunMap> {
  const { FlexAssembler, objectRule } = await import('stream-json/core/utils/flex-assembler.js')
  const { createJsonTokenReader } = await import('../../shared/json-stream/json-token-reader')
  const runs: GoogleSetupRunMap = Object.create(null)
  const assembler = new FlexAssembler<{ runs?: unknown }>({
    objectRules: [
      objectRule<GoogleSetupRunMap>({
        filter: (path) => path.length === 1 && path[0] === 'runs',
        create: () => runs,
        add: (target, id, value) => {
          target[id] = GoogleSetupRunSchema.parse(value)
        }
      })
    ]
  })
  const reader = createJsonTokenReader((token) => assembler.consume(token))
  const chunk = 8 * 1024
  for (let offset = 0; offset < text.length; offset += chunk) {
    reader.write(text.slice(offset, offset + chunk))
    await yieldToHost()
  }
  reader.end()
  return assembler.current?.runs === runs ? runs : parseGoogleSetupRuns(assembler.current)
}

export function* encodeGoogleSetupRuns(runs: GoogleSetupRunMap): Generator<string> {
  let chunk = '{"runs":{'
  let comma = ''
  for (const botId of Object.keys(runs)) {
    chunk += `${comma}${JSON.stringify(botId)}:${JSON.stringify(runs[botId])}`
    comma = ','
    if (chunk.length >= 64 * 1024) {
      yield chunk
      chunk = ''
    }
  }
  yield `${chunk}}}\n`
}
