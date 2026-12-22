/// <reference types="chrome" />
import { createHash } from 'node:crypto'
import { webContents } from 'electron'
import {
  BrowserExtensionApiError,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { hasBrowserExtensionUserGesture } from '../permissions/browser-extension-user-gesture'
import { getBrowserExtensionDocumentId } from '../tabs-and-windows/browser-extension-document-ids'
import { chromeFrameId } from '../tabs-and-windows/browser-extension-frame-projection'
import * as t from './scripting-active-tab-targets'

// Limits: ISOLATED exposes runtime.id/getURL only (messaging/storage reject); ISOLATED/CSS target main frame only; files run in one guarded block; CSS lacks renderer origin guard.
type TargetFiles = { target: t.ActiveTabTarget; files?: string[] }
type ScriptInjection = TargetFiles & {
  funcSource?: string
  args?: unknown[]
  world?: 'MAIN' | 'ISOLATED'
}
type CssInjection = TargetFiles & { css?: string; origin?: 'AUTHOR' | 'USER' }
let nextWorldId = 10_000
const isolatedWorlds = new WeakMap<Electron.Session, Map<string, number>>()
const insertedCssByTabId = new Map<
  number,
  { session: Electron.Session; entries: Map<string, string[]> }
>()
const worldIdFor = (sess: Electron.Session, extId: string): number => {
  const map = isolatedWorlds.get(sess) ?? new Map<string, number>()
  const id = map.get(extId) ?? nextWorldId++
  return (isolatedWorlds.set(sess, map.set(extId, id)), id)
}
function installIsolatedApi(extId: string, base: string, key: string): void {
  Reflect.deleteProperty(globalThis, key)
  const ch: unknown = Reflect.get(globalThis, 'chrome')
  const rt: unknown = ch && typeof ch === 'object' ? Reflect.get(ch, 'runtime') : null
  if (rt && typeof rt === 'object' && Reflect.get(rt, 'id') === extId) {
    return
  }
  const fail = (api: string) => () => {
    Reflect.set(globalThis, key, api)
    throw new Error(api)
  }
  const ev = (api: string) => ({
    addListener: fail(api),
    removeListener() {},
    hasListener: () => false
  })
  const api = {
    runtime: {
      id: extId,
      getURL: (p: string) => new URL(String(p).replace(/^\/+/, ''), base).href,
      sendMessage: fail('chrome.runtime.sendMessage'),
      connect: fail('chrome.runtime.connect'),
      onMessage: ev('chrome.runtime.onMessage'),
      onConnect: ev('chrome.runtime.onConnect')
    },
    get storage() {
      return fail('chrome.storage')()
    }
  }
  Reflect.set(globalThis, 'chrome', api)
  Reflect.set(globalThis, 'browser', api)
}
const bootstrapCode = (extId: string, origin: string): string =>
  t.guardIife(
    `(${installIsolatedApi.toString()})(${JSON.stringify(extId)},${JSON.stringify(`chrome-extension://${extId}/`)},${JSON.stringify(t.UNSUPPORTED_KEY)})`,
    origin
  )
const deny = (c: BrowserExtensionCaller, g: { contents: Electron.WebContents }) =>
  t.activeTabDenied(c.extension.id, g.contents.isDestroyed() ? '' : g.contents.getURL())
const runIso = (c: Electron.WebContents, w: number, code: string, g: boolean, url?: string) =>
  c.executeJavaScriptInIsolatedWorld(w, [url ? { code, url } : { code }], g)
const dropCss = (c: Electron.WebContents, k: string) =>
  c.isDestroyed() ? Promise.resolve() : c.removeInsertedCSS(k).catch(() => {})
const PROBE_CODE = `(()=>{const g=globalThis,u=g.${t.UNSUPPORTED_KEY}??null;delete g.${t.UNSUPPORTED_KEY};return u})()`
export async function executeActiveTabScript(
  caller: BrowserExtensionCaller,
  inj: ScriptInjection
): Promise<chrome.scripting.InjectionResult[]> {
  if ((inj.files !== undefined) === (inj.funcSource !== undefined)) {
    throw new BrowserExtensionApiError("Exactly one of 'files' and 'func' must be specified.")
  }
  if (inj.args !== undefined && inj.funcSource === undefined) {
    throw new BrowserExtensionApiError("'args' may not be used with file injections.")
  }
  const grant = t.requireActiveTabGrant(caller, inj.target.tabId)
  const { contents, origin } = grant
  const extId = caller.extension.id
  const world = inj.world ?? 'ISOLATED'
  const scripts =
    inj.files !== undefined
      ? t.wrapFilesWithOriginGuard(await t.readExtensionFiles(caller.extension, inj.files), origin)
      : [{ code: t.buildFunctionCode(inj.funcSource ?? '', inj.args, origin), url: '' }]
  if (!t.grantMatches(caller, grant)) {
    throw deny(caller, grant)
  }
  const frames = t.resolveFrames(extId, contents, inj.target, origin)
  const iso = world === 'ISOLATED'
  if (iso && (inj.target.frameIds || inj.target.documentIds) && frames.some((f) => f.parent)) {
    throw new BrowserExtensionApiError(
      'Isolated-world activeTab scripting into subframes is not supported.'
    )
  }
  const race = <T>(p: Promise<T>) => t.raceTabLifetime(contents, p)
  const gesture = hasBrowserExtensionUserGesture(caller)
  const results: chrome.scripting.InjectionResult[] = []
  for (const frame of frames) {
    if (!t.grantMatches(caller, grant)) {
      throw deny(caller, grant)
    }
    if (!t.isFrameAllowed(frame, origin)) {
      if (inj.target.allFrames) {
        continue
      }
      throw deny(caller, grant)
    }
    if (iso && frame.parent) {
      continue
    }
    const [frameId, documentId] = [chromeFrameId(frame), getBrowserExtensionDocumentId(frame)]
    const worldId = iso ? worldIdFor(caller.session, extId) : 0
    let value: unknown = null
    let aborted =
      iso &&
      (await race(runIso(contents, worldId, bootstrapCode(extId, origin), false)).then(
        (res) => res === t.ORIGIN_MISMATCH_SENTINEL || !t.grantMatches(caller, grant),
        () => true
      ))
    for (const s of aborted ? [] : scripts) {
      if (!t.grantMatches(caller, grant)) {
        aborted = true
        break
      }
      try {
        const run = iso
          ? runIso(contents, worldId, s.code, gesture, s.url || undefined)
          : frame.executeJavaScript(s.url ? `${s.code}\n//# sourceURL=${s.url}` : s.code, gesture)
        value = await race(run)
        if (value === t.ORIGIN_MISMATCH_SENTINEL) {
          aborted = true
          break
        }
      } catch {
        if (frame.isDestroyed() || contents.isDestroyed() || !t.grantMatches(caller, grant)) {
          aborted = true
          break
        }
        const bad: unknown = iso
          ? await race(runIso(contents, worldId, PROBE_CODE, false)).catch(() => null)
          : null
        if (typeof bad === 'string') {
          throw new BrowserExtensionApiError(
            `activeTab isolated-world scripts cannot use ${bad} in Electron; declare host_permissions or use world: "MAIN".`
          )
        }
        value = null
      }
    }
    if (aborted) {
      if (inj.target.allFrames && t.grantMatches(caller, grant)) {
        continue
      }
      throw deny(caller, grant)
    }
    results.push({ documentId, frameId, result: value === undefined ? null : value })
  }
  return results
}
export async function applyActiveTabCss(
  caller: BrowserExtensionCaller,
  inj: CssInjection,
  mode: 'insert' | 'remove'
): Promise<void> {
  if ((inj.files !== undefined) === (inj.css !== undefined)) {
    throw new BrowserExtensionApiError("Exactly one of 'files' and 'css' must be specified.")
  }
  const grant = t.requireActiveTabGrant(caller, inj.target.tabId)
  const { contents, tabId, origin } = grant
  const frames = t.resolveFrames(caller.extension.id, contents, inj.target, origin)
  if (frames.length === 0) {
    return
  }
  const explicit = Boolean(inj.target.frameIds || inj.target.documentIds)
  if (!frames.some((f) => !f.parent) || (explicit && frames.some((f) => f.parent))) {
    throw new BrowserExtensionApiError('activeTab CSS injection into subframes is not supported.')
  }
  const payloads =
    inj.css !== undefined
      ? [inj.css]
      : (await t.readExtensionFiles(caller.extension, inj.files ?? [])).map((f) => f.code)
  const cssOrigin: 'author' | 'user' = inj.origin === 'USER' ? 'user' : 'author'
  for (const css of payloads) {
    if (!t.grantMatches(caller, grant)) {
      throw deny(caller, grant)
    }
    const id = `${caller.extension.id}\0${cssOrigin}\0${createHash('sha256').update(css).digest('hex')}`
    if (mode === 'insert') {
      const insert = contents.insertCSS(css, { cssOrigin })
      const key = await t.raceTabLifetime(contents, insert).catch(() => null)
      if (key === null || contents.isDestroyed() || !t.grantMatches(caller, grant)) {
        const drop = (k: string) => void dropCss(contents, k)
        void (key !== null ? drop(key) : insert.then(drop, () => {}))
        throw deny(caller, grant)
      }
      const tabState = insertedCssByTabId.get(tabId) ?? {
        session: caller.session,
        entries: new Map<string, string[]>()
      }
      const list = tabState.entries.get(id) ?? []
      list.push(key)
      tabState.entries.set(id, list)
      insertedCssByTabId.set(tabId, tabState)
      continue
    }
    const state = insertedCssByTabId.get(tabId)
    const keys = state?.entries.get(id)
    if (state && keys) {
      state.entries.delete(id)
      if (state.entries.size === 0) {
        insertedCssByTabId.delete(tabId)
      }
      await Promise.all(keys.map((k) => dropCss(contents, k)))
    }
  }
}
export const forgetBrowserExtensionInsertedCssForTab = (tabId: number): void => {
  insertedCssByTabId.delete(tabId)
}
export function forgetBrowserExtensionInsertedCssInSession(
  sess: Electron.Session,
  extId: string
): void {
  isolatedWorlds.get(sess)?.delete(extId)
  insertedCssByTabId.forEach(({ session, entries }, tabId) => {
    if (session !== sess) {
      return
    }
    const c = webContents.fromId(tabId)
    entries.forEach((keys, key) => {
      if (key.startsWith(`${extId}\0`)) {
        entries.delete(key)
        if (c) {
          keys.forEach((k) => void dropCss(c, k))
        }
      }
    })
    if (entries.size === 0) {
      insertedCssByTabId.delete(tabId)
    }
  })
}
