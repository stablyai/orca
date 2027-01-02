import { readFile, stat } from 'node:fs/promises'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '#shared/validation/plain-record'
import { GoogleSetupRunSchema } from '../../shared/google/google-setup-run'
import type { GoogleSetupRunMap } from './google-setup-active-runs'

type FileVersion = { identity: string; changed: bigint }
type FileRevision = { text?: string; version?: FileVersion }
export type UnsupportedRuns = FileRevision & {
  ids: Set<string>
  raw?: Map<string, string>
  pages: { botId: string; browserPageId: string }[] | null
}
export type GoogleSetupProfile = { runs: GoogleSetupRunMap; unsupported?: UnsupportedRuns }

function addRun(profile: GoogleSetupProfile, id: string, value: unknown): void {
  const parsed = GoogleSetupRunSchema.safeParse(value)
  if (parsed.success && parsed.data.botId === id) {
    profile.runs[id] = parsed.data
  } else {
    const unsupported: UnsupportedRuns = (profile.unsupported ??= {
      ids: new Set<string>(),
      pages: []
    })
    unsupported.ids.add(id)
    if (
      isPlainRecord(value) &&
      value.botId === id &&
      typeof value.browserPageId === 'string' &&
      value.browserPageId
    ) {
      unsupported.pages?.push({ botId: id, browserPageId: value.browserPageId })
    } else {
      unsupported.pages = null
    }
  }
}

function decodeFile(file: unknown, text: string, profile?: GoogleSetupProfile): GoogleSetupProfile {
  if (isPlainRecord(file) && Object.keys(file).length === 0) {
    return { runs: {} }
  }
  if (!isPlainRecord(file) || !isPlainRecord(file.runs) || Object.keys(file).length !== 1) {
    throw new SyntaxError('Invalid Google setup file.')
  }
  if (!profile) {
    profile = { runs: Object.create(null) }
    for (const id of Object.keys(file.runs)) {
      addRun(profile, id, file.runs[id])
    }
  }
  if (profile.unsupported) {
    profile.unsupported.text = text
  }
  return profile
}

export function parseGoogleSetupRunsText(text: string): GoogleSetupProfile {
  return decodeFile(JSON.parse(text), text)
}

export async function googleSetupFileVersion(path: string): Promise<FileVersion> {
  const s = await stat(path, { bigint: true })
  return { identity: [s.dev, s.ino, s.size, s.mtimeNs].join(':'), changed: s.ctimeNs }
}

// Only partial or unreadable files need a version. Confirm the first one against the actual read.
export async function sameGoogleSetupFile(path: string, file: FileRevision): Promise<boolean> {
  try {
    const version = await googleSetupFileVersion(path)
    if (file.version) {
      return file.version.identity === version.identity && file.version.changed === version.changed
    }
    if (file.text !== (await readFile(path, 'utf-8'))) {
      return false
    }
    // A concurrent save can publish a newer version while the read is pending.
    file.version ??= version
    return true
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return false
  }
}

export function createGoogleSetupRunReader() {
  let failedParse: FileRevision | undefined
  return async (path: string, unsupported?: UnsupportedRuns) => {
    const previous = failedParse ?? unsupported
    if (previous && (await sameGoogleSetupFile(path, previous))) {
      if (failedParse) {
        failedParse.text = undefined
      }
      return null
    }
    failedParse = undefined
    const text = await readFile(path, 'utf-8')
    try {
      return text.length > 64 * 1024
        ? await readLargeGoogleSetupRuns(text)
        : parseGoogleSetupRunsText(text)
    } catch (error) {
      failedParse = { text }
      throw error
    }
  }
}

// Large profiles are parsed and validated one bot at a time, yielding between token batches.
async function readLargeGoogleSetupRuns(text: string): Promise<GoogleSetupProfile> {
  const { FlexAssembler, objectRule } = await import('stream-json/core/utils/flex-assembler.js')
  const { createJsonTokenReader } = await import('../../shared/json-stream/json-token-reader')
  const profile: GoogleSetupProfile = { runs: Object.create(null) }
  const assembler = new FlexAssembler<{ runs?: unknown }>({
    objectRules: [
      objectRule<GoogleSetupRunMap>({
        filter: (path) => path.length === 1 && path[0] === 'runs',
        create: () => profile.runs,
        add: (_, id, value) => addRun(profile, id, value)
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
  return decodeFile(assembler.current, text, profile)
}

// Keep the original JSON of unfamiliar entries, including numbers this build cannot represent.
async function unsupportedRecords(profile: UnsupportedRuns): Promise<Map<string, string>> {
  if (profile.raw) {
    return profile.raw
  }
  const { createScanner } = await import('jsonc-parser')
  const source = profile.text!
  const scanner = createScanner(source, true)
  const records = new Map<string, string>()
  let depth = 0
  let key: string | undefined
  let previous = ''
  let bindingFields = 0
  let start = 0
  let nextYield = 8192
  while (scanner.getPosition() < source.length) {
    scanner.scan()
    const offset = scanner.getTokenOffset()
    const token = source[offset]
    if (offset >= nextYield) {
      await yieldToHost()
      nextYield = offset + 8192
    }
    // JSON.parse keeps only the last occurrence of a repeated owner or page field.
    if (depth === 3 && token === '"' && previous !== ':') {
      const field = scanner.getTokenValue()
      if (field === 'botId' || field === 'browserPageId') {
        bindingFields++
      }
    }
    previous = token
    // The validated envelope contains only { runs: { ... } }.
    if (depth === 2) {
      if (token === '"' && key === undefined) {
        key = scanner.getTokenValue()
        start = offset
      }
      if (token === ',' || token === '}') {
        if (key !== undefined && profile.ids.has(key)) {
          if (records.has(key)) {
            profile.pages = null
            throw new SyntaxError('Duplicate Google setup record.')
          }
          if (bindingFields !== 2) {
            profile.pages = null
          }
          records.set(key, source.slice(start, offset))
        }
        key = undefined
        bindingFields = 0
      }
    }
    if (token === '{' || token === '[') {
      depth++
    } else if (token === '}' || token === ']') {
      depth--
    }
  }
  if (records.size !== profile.ids.size) {
    throw new SyntaxError('Incomplete Google setup records.')
  }
  profile.raw = records
  return records
}

export async function* encodeGoogleSetupRuns(
  runs: GoogleSetupRunMap,
  unsupported?: UnsupportedRuns,
  removed?: ReadonlySet<string>
): AsyncGenerator<string> {
  const raw = unsupported ? await unsupportedRecords(unsupported) : []
  if (removed?.size && !unsupported?.pages) {
    throw new SyntaxError('Ambiguous Google setup ownership.')
  }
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
  for (const [id, record] of raw) {
    if (removed?.has(id)) {
      continue
    }
    chunk += comma + record
    comma = ','
    if (chunk.length >= 64 * 1024) {
      yield chunk
      chunk = ''
    }
  }
  yield `${chunk}}}\n`
}
