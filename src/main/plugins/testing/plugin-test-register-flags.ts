import liveFs, { realpathSync } from 'node:fs'
import type { ImportAttributes, LoadHookContext, ResolveHookContext } from 'node:module'
import livePath, { resolve as pathResolve } from 'node:path'
import liveUrl, { fileURLToPath, pathToFileURL } from 'node:url'
import type { ResolveContext } from './plugin-test-hooks'

export type SerializedError = {
  name?: string
  message: string
  code?: string
  url?: string
  stack?: string
}

export type LoadContext = {
  format?: string | null
  conditions?: string[]
  importAttributes?: Record<string, string>
}

export type BuiltinFileOverride = { url: string; path: string; source: string }

const WORKER_VALUE_FLAGS = new Set(['--conditions', '-C'])
const WORKER_BOOL_FLAGS = new Set([
  '--preserve-symlinks',
  '--preserve-symlinks-main',
  '--experimental-strip-types',
  '--no-experimental-strip-types',
  '--no-strip-types',
  '--experimental-detect-module',
  '--no-experimental-detect-module',
  '--experimental-import-text',
  '--experimental-addon-modules',
  '--experimental-wasm-modules',
  '--no-global-search-paths'
])

type BuiltinEntry = [object, string, unknown]

const FS_KEYS = [
  'readFileSync',
  'realpathSync',
  'openSync',
  'readSync',
  'closeSync',
  'statSync',
  'lstatSync',
  'readlinkSync',
  'existsSync'
]
const PATH_KEYS = [
  'resolve',
  'normalize',
  'dirname',
  'basename',
  'isAbsolute',
  'toNamespacedPath',
  'join'
]
const URL_KEYS = ['fileURLToPath', 'pathToFileURL']

// Snapshot every builtin, global, and prototype method used on the main thread after startup so
// test mocks (including `syncBuiltinESMExports()` and prototype mutations) cannot affect hooks.
export const OrigError = Error
const OrigSyntaxError = SyntaxError
const OrigTypeError = TypeError
const OrigRangeError = RangeError
export const origCaptureStackTrace = Error.captureStackTrace
export const origReflectApply = Reflect.apply
const reflectGet = Reflect.get
const reflectSet = Reflect.set
const defineProperty = Object.defineProperty
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor
const objectHasOwn = Object.hasOwn
const objectProto = Object.prototype
const toStringVal = String
export const origFileURLToPath = fileURLToPath
const OrigURL = URL
const OrigArrayBuffer = ArrayBuffer
const OrigUint8Array = Uint8Array
const origBufferFrom = Buffer.from
const origReadFileSync = liveFs.readFileSync
const fsTarget: object = liveFs

const textDecoder = new TextDecoder()
const textDecoderDecode = TextDecoder.prototype.decode
const decodeUtf8 = (input: ArrayBuffer | ArrayBufferView): string =>
  origReflectApply(textDecoderDecode, textDecoder, [input])

const strStartsWithFn = String.prototype.startsWith
const strStartsWith = (str: string, prefix: string): boolean =>
  origReflectApply(strStartsWithFn, str, [prefix])

const strIncludesFn = String.prototype.includes
const strIncludes = (str: string, search: string): boolean =>
  origReflectApply(strIncludesFn, str, [search])

const strTrimFn = String.prototype.trim
const strTrim = (str: string): string => origReflectApply(strTrimFn, str, [])

const strReplaceFn = String.prototype.replace
const strReplace = (str: string, pattern: RegExp, replacement: string): string =>
  origReflectApply(strReplaceFn, str, [pattern, replacement])

const reExecFn = RegExp.prototype.exec
const reExec = (re: RegExp, str: string): RegExpExecArray | null =>
  origReflectApply(reExecFn, re, [str])

const DATA_MIME_RE = /^data:([^;,]*)/i
const RANGE_PREFIX_RE = /^RangeError:/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isBinaryOrTextSource(value: unknown): value is string | ArrayBuffer | Uint8Array {
  return (
    typeof value === 'string' || value instanceof OrigArrayBuffer || value instanceof OrigUint8Array
  )
}

function captureBuiltins(): BuiltinEntry[] {
  const entries: BuiltinEntry[] = []
  const add = (target: object, keys: readonly string[]): void => {
    for (const key of keys) {
      const value = reflectGet(target, key)
      if (typeof value === 'function') {
        entries.push([target, key, value])
      }
    }
  }
  add(liveFs, FS_KEYS)
  add(livePath, PATH_KEYS)
  add(livePath.posix, PATH_KEYS)
  add(livePath.win32, PATH_KEYS)
  add(liveUrl, URL_KEYS)
  return entries
}

const SNAPSHOTTED_BUILTINS = captureBuiltins()

/**
 * Temporarily restores writable/configurable patched builtins while calling an external sync
 * hook's `nextResolve`/`nextLoad` on the main thread, so Node's default loader stays isolated.
 */
export function withRestoredBuiltins<T>(
  fn: () => T,
  fileOverride?: BuiltinFileOverride
): {
  value: T
  hadUnrestorableMock: boolean
  fileOverrideHit: boolean
} {
  const saved: [object, string, PropertyDescriptor, boolean][] = []
  let savedLen = 0
  let hadUnrestorableMock = false
  let fileOverrideHit = false
  for (let i = 0; i < SNAPSHOTTED_BUILTINS.length; i++) {
    const [target, key, original] = SNAPSHOTTED_BUILTINS[i]
    const replacement =
      fileOverride && target === fsTarget && key === 'readFileSync'
        ? function readFileSyncWithOverride(
            this: unknown,
            file: unknown,
            options?: unknown
          ): string | Buffer {
            const matches =
              typeof file === 'string'
                ? file === fileOverride.path || file === fileOverride.url
                : file instanceof OrigURL && file.href === fileOverride.url
            if (matches) {
              fileOverrideHit = true
              const hasEncoding =
                typeof options === 'string' ||
                (isRecord(options) && typeof options.encoding === 'string')
              return hasEncoding ? fileOverride.source : origBufferFrom(fileOverride.source)
            }
            return origReflectApply(origReadFileSync, this, [file, options])
          }
        : original
    if (reflectGet(target, key) === replacement) {
      continue
    }
    const desc = getOwnPropertyDescriptor(target, key)
    if (!desc) {
      continue
    }
    if (desc.configurable) {
      saved[savedLen++] = [target, key, desc, true]
      defineProperty(target, key, {
        value: replacement,
        writable: true,
        enumerable: desc.enumerable ?? true,
        configurable: true
      })
    } else if (desc.writable) {
      saved[savedLen++] = [target, key, desc, false]
      reflectSet(target, key, replacement)
    } else {
      hadUnrestorableMock = true
    }
  }
  try {
    return { value: fn(), hadUnrestorableMock, fileOverrideHit }
  } finally {
    for (let i = savedLen - 1; i >= 0; i--) {
      const [target, key, desc, configurable] = saved[i]
      if (configurable) {
        defineProperty(target, key, desc)
      } else {
        reflectSet(target, key, desc.value)
      }
    }
  }
}

export function hasInlineSourceMap(source: string | ArrayBuffer | Uint8Array): boolean {
  const text = typeof source === 'string' ? source : decodeUtf8(source)
  return strIncludes(text, '//# sourceMappingURL=')
}

export function sourceMatchesMockedRead(
  url: string,
  source: string | ArrayBuffer | Uint8Array | undefined
): boolean {
  if (source === undefined || !strStartsWith(url, 'file:')) {
    return false
  }
  try {
    const text = typeof source === 'string' ? source : decodeUtf8(source)
    const mocked = liveFs.readFileSync(origFileURLToPath(url), 'utf8')
    const mockedText = typeof mocked === 'string' ? mocked : decodeUtf8(mocked)
    return text === mockedText
  } catch {
    return false
  }
}

export function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined
  }
  if (!objectHasOwn(error, 'code') && objectHasOwn(objectProto, 'code')) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

export function normalizeDataUrlFormatError(url: string, error: unknown): unknown {
  if (errorCode(error) === 'ERR_INVALID_RETURN_PROPERTY_VALUE' && strStartsWith(url, 'data:')) {
    const match = reExec(DATA_MIME_RE, url)
    const mime = (match && match[1] ? strTrim(match[1]) : '') || 'text/plain'
    const rangeError = new OrigRangeError(`Unknown module format: ${mime} for URL ${url}`)
    defineProperty(rangeError, 'code', {
      value: 'ERR_UNKNOWN_MODULE_FORMAT',
      writable: true,
      enumerable: true,
      configurable: true
    })
    if (rangeError.stack) {
      defineProperty(rangeError, 'stack', {
        value: strReplace(
          rangeError.stack,
          RANGE_PREFIX_RE,
          'RangeError [ERR_UNKNOWN_MODULE_FORMAT]:'
        ),
        writable: true,
        configurable: true
      })
    }
    return rangeError
  }
  return error
}

export function serializeError(error: unknown): SerializedError {
  if (!(error instanceof OrigError)) {
    return { message: toStringVal(error) }
  }
  const code = reflectGet(error, 'code')
  const url = reflectGet(error, 'url')
  return {
    name: error.name,
    message: error.message,
    code: typeof code === 'string' ? code : undefined,
    url: typeof url === 'string' ? url : undefined,
    stack: typeof error.stack === 'string' ? error.stack : undefined
  }
}

export function deserializeError(err: SerializedError): Error {
  const Ctor =
    err.name === 'SyntaxError'
      ? OrigSyntaxError
      : err.name === 'TypeError'
        ? OrigTypeError
        : err.name === 'RangeError'
          ? OrigRangeError
          : OrigError
  const error = new Ctor(err.message)
  if (err.name && error.name !== err.name) {
    error.name = err.name
  }
  if (err.code !== undefined) {
    defineProperty(error, 'code', {
      value: err.code,
      writable: true,
      enumerable: true,
      configurable: true
    })
  }
  if (err.url !== undefined) {
    defineProperty(error, 'url', {
      value: err.url,
      writable: true,
      enumerable: true,
      configurable: true
    })
  }
  if (err.stack !== undefined) {
    defineProperty(error, 'stack', { value: err.stack, writable: true, configurable: true })
  }
  return error
}

export function isSerializedError(value: unknown): value is SerializedError {
  return isRecord(value) && typeof value.message === 'string'
}

function tokenizeNodeOptions(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  let hasToken = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (inQuotes) {
      if (ch === '\\' && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === '\\')) {
        current += raw[++i]
      } else if (ch === '"') {
        inQuotes = false
      } else {
        current += ch
      }
    } else if (ch === '"') {
      inQuotes = true
      hasToken = true
    } else if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
    } else {
      current += ch
      hasToken = true
    }
  }
  if (hasToken) {
    tokens.push(current)
  }
  return tokens
}

function isSelfImport(value: string, selfUrl: string, selfFilename: string): boolean {
  if (value === selfUrl) {
    return true
  }
  try {
    const candidate = value.startsWith('file:') ? fileURLToPath(value) : pathResolve(value)
    return realpathSync(candidate) === realpathSync(selfFilename)
  } catch {
    return value === pathToFileURL(selfFilename).href
  }
}

export function parseStartupFlags(
  selfUrl: string,
  selfFilename: string
): {
  hasExternalPreload: boolean
  hasAsyncLoaderFlag: boolean
  workerExecArgv: string[]
} {
  const allArgs = [...tokenizeNodeOptions(process.env.NODE_OPTIONS ?? ''), ...process.execArgv]
  let hasExternalPreload = false
  let hasAsyncLoaderFlag = false
  const workerExecArgv: string[] = []
  for (let i = 0; i < allArgs.length; i++) {
    const arg = allArgs[i]
    const eq = arg.indexOf('=')
    const flag = eq !== -1 ? arg.slice(0, eq) : arg
    const inlineValue = eq !== -1 ? arg.slice(eq + 1) : undefined
    if (flag === '--loader' || flag === '--experimental-loader') {
      hasAsyncLoaderFlag = true
      if (inlineValue === undefined && i + 1 < allArgs.length) {
        i++
      }
    } else if (flag === '-r' || flag === '--require') {
      hasExternalPreload = true
      if (inlineValue === undefined && i + 1 < allArgs.length) {
        i++
      }
    } else if (flag === '--import') {
      const value = inlineValue ?? allArgs[++i] ?? ''
      if (!isSelfImport(value, selfUrl, selfFilename)) {
        hasExternalPreload = true
      }
    } else if (WORKER_BOOL_FLAGS.has(arg)) {
      workerExecArgv.push(arg)
    } else if (WORKER_VALUE_FLAGS.has(flag)) {
      if (inlineValue !== undefined) {
        workerExecArgv.push(arg)
      } else if (i + 1 < allArgs.length) {
        workerExecArgv.push(flag, allArgs[++i])
      }
    }
  }
  return { hasExternalPreload, hasAsyncLoaderFlag, workerExecArgv }
}

export function workerEnvWithoutNodeOptions(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key.toUpperCase() !== 'NODE_OPTIONS') {
      env[key] = value
    }
  }
  return env
}

function cloneConditions(conditions?: readonly string[]): string[] | undefined {
  if (!conditions) {
    return undefined
  }
  const copy: string[] = []
  for (let i = 0; i < conditions.length; i++) {
    copy[i] = conditions[i]
  }
  return copy
}

export function cloneImportAttributes(
  attrs?: ImportAttributes
): Record<string, string> | undefined {
  if (!attrs) {
    return undefined
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === 'string') {
      out[key] = value
    }
  }
  return out
}

export function cloneResolveContext(context: ResolveHookContext): ResolveContext {
  const out: ResolveContext = {}
  if (objectHasOwn(context, 'parentURL') && context.parentURL !== undefined) {
    out.parentURL = context.parentURL
  }
  if (objectHasOwn(context, 'conditions') && context.conditions !== undefined) {
    out.conditions = cloneConditions(context.conditions)
  }
  if (objectHasOwn(context, 'importAttributes') && context.importAttributes !== undefined) {
    out.importAttributes = cloneImportAttributes(context.importAttributes)
  }
  return out
}

export function cloneLoadContext(context: LoadHookContext): LoadContext {
  const out: LoadContext = {}
  if (objectHasOwn(context, 'format') && context.format !== undefined) {
    out.format = context.format
  }
  if (objectHasOwn(context, 'conditions') && context.conditions !== undefined) {
    out.conditions = cloneConditions(context.conditions)
  }
  if (objectHasOwn(context, 'importAttributes') && context.importAttributes !== undefined) {
    out.importAttributes = cloneImportAttributes(context.importAttributes)
  }
  return out
}
