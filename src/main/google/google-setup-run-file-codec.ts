import { readFile, stat } from 'node:fs/promises'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { GoogleSetupRunSchema } from '../../shared/google/google-setup-run'
import type { GoogleSetupRunMap } from './google-setup-active-runs'

const FileSchema = lazyZodSchema(() =>
  z.object({ runs: z.record(z.string(), GoogleSetupRunSchema).default({}) })
)

export function parseGoogleSetupRunsText(text: string): GoogleSetupRunMap {
  return FileSchema.parse(JSON.parse(text)).runs
}

export function createGoogleSetupRunReader() {
  let failedParse: { version: string | undefined } | undefined
  return async (path: string) => {
    // A failed read can retry directly. Only check file metadata before repeating a failed parse.
    const version = failedParse
      ? await stat(path, { bigint: true }).then(
          (s) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`,
          () => undefined
        )
      : undefined
    if (version && version === failedParse?.version) {
      return null
    }
    failedParse = undefined
    const text = await readFile(path, 'utf-8')
    try {
      return text.length > 64 * 1024
        ? await readLargeGoogleSetupRuns(text)
        : parseGoogleSetupRunsText(text)
    } catch (error) {
      failedParse = { version }
      throw error
    }
  }
}

// Large profiles are parsed and validated one bot at a time, yielding between token batches.
async function readLargeGoogleSetupRuns(text: string): Promise<GoogleSetupRunMap> {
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
  return assembler.current?.runs === runs ? runs : FileSchema.parse(assembler.current).runs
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
