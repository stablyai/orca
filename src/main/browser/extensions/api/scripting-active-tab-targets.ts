import { randomBytes } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { Script } from 'node:vm'
import { parseChromeExtensionUrl } from '../../../../shared/browser/extensions/browser-extension-url'
import {
  BROWSER_EXTENSION_ORIGINAL_MANIFEST_FILE,
  BROWSER_EXTENSION_WORKER_TOKEN_FILE
} from '../../../../shared/browser/extensions/browser-extension-worker-api'
import {
  BrowserExtensionApiError,
  extensionHasPermission,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  referencesParentDirectory,
  resolveInsideExtensionDirectory
} from '../installation/browser-extension-manifest'
import * as activeTab from '../permissions/browser-extension-active-tab'
import { getBrowserExtensionDocumentId } from '../tabs-and-windows/browser-extension-document-ids'
import { chromeFrameId } from '../tabs-and-windows/browser-extension-frame-projection'
import { requireCallerTab } from '../tabs-and-windows/browser-extension-tab-model'
export type ActiveTabTarget = {
  tabId: number
  allFrames?: boolean
  frameIds?: number[]
  documentIds?: string[]
}
type ActiveTabGrant = NonNullable<
  ReturnType<typeof activeTab.getBrowserExtensionActiveTabScriptGrant>
>
export const ORIGIN_MISMATCH_SENTINEL = `__orca_at_mismatch_${randomBytes(8).toString('hex')}`
export const UNSUPPORTED_PREFIX = `__orca_at_unsupported_${randomBytes(8).toString('hex')}:`
export const UNSUPPORTED_KEY = `__orca_at_uk_${randomBytes(8).toString('hex')}`
export const UNSUPPORTED_API_MSG_PREFIX = 'activeTab isolated-world scripts cannot use '
export const UNSUPPORTED_API_MSG_SUFFIX =
  ' in Electron; declare host_permissions or use world: "MAIN".'
export const unsupportedApiMessage = (api: string): string =>
  `${UNSUPPORTED_API_MSG_PREFIX}${api}${UNSUPPORTED_API_MSG_SUFFIX}`
const UNSUPPORTED_APIS = [
  'chrome.runtime.sendMessage',
  'chrome.runtime.connect',
  'chrome.runtime.onMessage',
  'chrome.runtime.onConnect',
  'chrome.storage'
] as const
export function unsupportedApiErrorMessage(err: unknown): string | null {
  if (!err || typeof err !== 'object') {
    return null
  }
  if (Object.hasOwn(err, UNSUPPORTED_KEY)) {
    const api = Reflect.get(err, UNSUPPORTED_KEY)
    if (typeof api === 'string' && api.length > 0) {
      return unsupportedApiMessage(api)
    }
  }
  const msg = err instanceof Error ? err.message : null
  if (!msg) {
    return null
  }
  for (const api of UNSUPPORTED_APIS) {
    const expected = unsupportedApiMessage(api)
    if (msg === expected || msg.endsWith(expected)) {
      return expected
    }
  }
  return null
}
const [UK_JSON, PREF_JSON] = [JSON.stringify(UNSUPPORTED_KEY), JSON.stringify(UNSUPPORTED_PREFIX)]
const PRIVATE_FILES = new Set([
  BROWSER_EXTENSION_WORKER_TOKEN_FILE.toLowerCase(),
  BROWSER_EXTENSION_ORIGINAL_MANIFEST_FILE.toLowerCase()
])
const STRICT_PROLOGUE =
  /^\s*(?:(?:\/\/[^\n]*(?:\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/)\s*)*(['"])use strict\1[ \t]*(?:;|\/\/[^\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/[ \t]*(?:;|\r?\n|$)|\r?\n|$)/
const INHERITED_ABOUT_URL = /^about:(?:blank|srcdoc)(?:[?#]|$)/i
const originMismatch = (origin: string): string => {
  const o = JSON.stringify(origin)
  return `location.origin!==${o}&&(window===top||!/^about:(?:blank|srcdoc)(?:[?#]|$)/i.test(location.href)||window.origin!==${o})`
}
const escapeJsString = (raw: string): string =>
  JSON.stringify(raw)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
const guardIsolatedExpr = (expr: string, origin: string): string =>
  `(()=>{if(${originMismatch(origin)})return ${JSON.stringify(ORIGIN_MISMATCH_SENTINEL)};const __P=Promise,__then=__P.prototype.then,__own=Object.prototype.hasOwnProperty;const __on=(e)=>{if(e&&typeof e==='object'&&__own.call(e,${UK_JSON}))return ${PREF_JSON}+e[${UK_JSON}];throw e};try{const __r=${expr};const __t=__r&&(typeof __r==='object'||typeof __r==='function')?__r.then:null;return typeof __t==='function'?__then.call(__r instanceof __P?__r:new __P((ok,no)=>__t.call(__r,ok,no)),undefined,__on):__r}catch(e){return __on(e)}})()`
export const guardIife = (expr: string, origin: string): string =>
  `(()=>{if(${originMismatch(origin)})return ${JSON.stringify(ORIGIN_MISMATCH_SENTINEL)};return ${expr}})()`
function compileChecked(sources: readonly string[], wrapped: string): string {
  try {
    sources.forEach((s) => void new Script(s))
    void new Script(wrapped)
  } catch {
    throw new BrowserExtensionApiError('Could not compile script for executeScript.')
  }
  return wrapped
}
export function wrapFilesWithOriginGuard(
  loaded: readonly { code: string; url: string }[],
  origin: string,
  isolated = false
): { code: string; url: string } {
  const codes = loaded.map((f) => f.code)
  const strict = codes.every((c) => STRICT_PROLOGUE.test(c)) ? "'use strict';\n" : ''
  const joined = codes.join('\n;\n')
  const body = isolated
    ? `try{\n${joined}\n}catch(__e){if(__e&&typeof __e==='object'&&Object.prototype.hasOwnProperty.call(__e,${UK_JSON})){${PREF_JSON}+__e[${UK_JSON}]}else{throw __e}}`
    : joined
  const wrapped = `${strict}if(${originMismatch(origin)}){${JSON.stringify(ORIGIN_MISMATCH_SENTINEL)}}else{\n${body}\n}`
  return { code: compileChecked(codes, wrapped), url: loaded.at(-1)?.url ?? '' }
}
export function activeTabDenied(extensionId: string, url: string): BrowserExtensionApiError {
  const ext = parseChromeExtensionUrl(url)
  return new BrowserExtensionApiError(
    /^chrome:/i.test(url)
      ? 'Cannot access a chrome:// URL'
      : ext && ext.extensionId !== extensionId
        ? 'Cannot access a chrome-extension:// URL of different extension'
        : activeTab.isRestrictedChromeWebStoreUrl(url)
          ? 'The extensions gallery cannot be scripted.'
          : 'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
  )
}
export const isFrameAllowed = (frame: Electron.WebFrameMain, origin: string): boolean =>
  !frame.isDestroyed() &&
  frame.origin === origin &&
  ((Boolean(frame.parent) && INHERITED_ABOUT_URL.test(frame.url)) ||
    activeTab.getActiveTabScriptableOrigin(frame.url) === origin)
const getGrant = (c: BrowserExtensionCaller, id: number) =>
  extensionHasPermission(c.extension, 'scripting', c.session)
    ? activeTab.getBrowserExtensionActiveTabScriptGrant(c.extension, c.session, id)
    : null
export function requireActiveTabGrant(
  caller: BrowserExtensionCaller,
  tabId: number
): ActiveTabGrant {
  const { contents } = requireCallerTab(caller, tabId)
  const grant = getGrant(caller, contents.id)
  if (!grant) {
    throw activeTabDenied(caller.extension.id, contents.getURL())
  }
  return grant
}
export const grantMatches = (caller: BrowserExtensionCaller, g: ActiveTabGrant): boolean => {
  const cur = getGrant(caller, g.tabId)
  return cur?.grantId === g.grantId && cur.origin === g.origin && cur.documentId === g.documentId
}
export function resolveFrames(
  extId: string,
  contents: Electron.WebContents,
  { frameIds, documentIds, allFrames, tabId }: ActiveTabTarget,
  origin: string
): Electron.WebFrameMain[] {
  if (frameIds && documentIds) {
    throw new BrowserExtensionApiError("Cannot specify both 'frameIds' and 'documentIds'.")
  }
  if (allFrames && (frameIds || documentIds)) {
    throw new BrowserExtensionApiError(
      "Cannot specify 'allFrames' if either 'frameIds' or 'documentIds' is specified."
    )
  }
  const main = contents.mainFrame
  if (!main || main.isDestroyed()) {
    throw activeTabDenied(extId, contents.getURL())
  }
  const live = main.framesInSubtree.filter((f) => !f.isDestroyed())
  const keys = documentIds ?? frameIds
  if (!keys) {
    if (!isFrameAllowed(main, origin)) {
      throw activeTabDenied(extId, main.url)
    }
    return allFrames ? live.filter((f) => isFrameAllowed(f, origin)) : [main]
  }
  const byDoc = documentIds !== undefined
  const byKey = new Map<number | string, Electron.WebFrameMain>(
    live.map((f) => [byDoc ? getBrowserExtensionDocumentId(f) : chromeFrameId(f), f])
  )
  return [...new Set<number | string>(keys)].map((key) => {
    const f = byKey.get(key)
    if (!f) {
      throw new BrowserExtensionApiError(
        `No ${byDoc ? 'document' : 'frame'} with id ${key} in tab ${tabId}`
      )
    }
    if (!isFrameAllowed(f, origin)) {
      throw activeTabDenied(extId, f.url)
    }
    return f
  })
}
export async function readExtensionFiles(ext: Electron.Extension, files: readonly string[]) {
  if (files.length === 0) {
    throw new BrowserExtensionApiError('At least one file must be specified.')
  }
  const fail = (file: string): never => {
    throw new BrowserExtensionApiError(`Could not load file: '${file}'.`)
  }
  const root = await realpath(ext.path).catch(() => fail(files[0]))
  return Promise.all(
    files.map(async (file) => {
      const resolved = resolveInsideExtensionDirectory(ext.path, file) ?? fail(file)
      const target = await realpath(resolved).catch(() => fail(file))
      const rel = relative(root, target)
      const norm = rel.split(sep).join('/')
      if (
        !rel ||
        isAbsolute(rel) ||
        referencesParentDirectory(rel) ||
        PRIVATE_FILES.has(norm.split(':')[0].toLowerCase())
      ) {
        fail(file)
      }
      const raw = await readFile(target, 'utf8').catch(() => fail(file))
      const url = `chrome-extension://${ext.id}/${norm.split('/').map(encodeURIComponent).join('/')}`
      return { code: raw.replace(/^\uFEFF/, ''), url }
    })
  )
}
const isExpr = (s: string): boolean => {
  try {
    void new Script(`(${s}\n)`)
    void new Script(`[${s}\n]`)
    return true
  } catch {
    return false
  }
}
export function buildFunctionCode(
  src: string,
  args: unknown[] | undefined,
  origin: string,
  isolated = false
): string {
  const t = src.trim()
  const rewritten = t.replace(/^(async\s+)?(\*?\s*[A-Za-z_$][\w$]*\s*\()/, '$1function $2')
  const fn = isExpr(t) ? t : rewritten !== t && isExpr(rewritten) ? rewritten : null
  if (!t || /\{\s*\[native code\]\s*\}$/.test(t) || !fn) {
    throw new BrowserExtensionApiError('Function could not be serialized for executeScript.')
  }
  let json: string | undefined
  try {
    json = JSON.stringify(args ?? [])
  } catch {}
  if (json === undefined) {
    throw new BrowserExtensionApiError('Arguments to executeScript must be JSON-serializable.')
  }
  const call = `(${fn}\n)(...JSON.parse(${escapeJsString(json)}))`
  return isolated ? guardIsolatedExpr(call, origin) : guardIife(call, origin)
}
export function raceTabLifetime<T>(contents: Electron.WebContents, run: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const off = (): void => {
      contents.removeListener('did-navigate', abort)
      contents.removeListener('render-process-gone', abort)
      contents.removeListener('destroyed', abort)
    }
    const abort = (): void => (off(), reject(new Error('Tab navigated or closed during injection')))
    contents.once('did-navigate', abort)
    contents.once('render-process-gone', abort)
    contents.once('destroyed', abort)
    run.then(
      (v) => (off(), resolve(v)),
      (e: unknown) => (off(), reject(e))
    )
  })
}
