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
type ActiveTabGrant = ReturnType<typeof t.requireActiveTabGrant>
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
function installIsolatedApi(
  extId: string,
  base: string,
  key: string,
  msgPrefix: string,
  msgSuffix: string
): void {
  const ch: unknown = Reflect.get(globalThis, 'chrome')
  const rt: unknown = ch && typeof ch === 'object' ? Reflect.get(ch, 'runtime') : null
  if (rt && typeof rt === 'object' && Reflect.get(rt, 'id') === extId) {
    return
  }
  const Err = Error
  const fail = (api: string) => () => {
    throw Object.assign(new Err(`${msgPrefix}${api}${msgSuffix}`), { [key]: api })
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
const deny = (c: BrowserExtensionCaller, g: { contents: Electron.WebContents }) =>
  t.activeTabDenied(c.extension.id, g.contents.isDestroyed() ? '' : g.contents.getURL())
const runIso = (c: Electron.WebContents, w: number, code: string, g: boolean, url?: string) =>
  c.executeJavaScriptInIsolatedWorld(w, [url ? { code, url } : { code }], g)
const dropCss = (c: Electron.WebContents, k: string) =>
  c.isDestroyed() ? Promise.resolve() : c.removeInsertedCSS(k).catch(() => {})
type ScriptInjection = TargetFiles & {
  funcSource?: string
  args?: unknown[]
  world?: 'MAIN' | 'ISOLATED'
}

function requireOneScriptSource(inj: ScriptInjection): void {
  if ((inj.files !== undefined) === (inj.funcSource !== undefined)) {
    throw new BrowserExtensionApiError("Exactly one of 'files' and 'func' must be specified.")
  }
  if (inj.args !== undefined && inj.funcSource === undefined) {
    throw new BrowserExtensionApiError("'args' may not be used with file injections.")
  }
}

/** Null for a subframe that `allFrames` passes over. */
function admitFrame(
  caller: BrowserExtensionCaller,
  grant: ActiveTabGrant,
  target: t.ActiveTabTarget,
  requestedDocs: ReadonlySet<string> | null,
  frame: Electron.WebFrameMain
): { frameId: number; documentId: string } | null {
  if (!t.grantMatches(caller, grant)) {
    throw deny(caller, grant)
  }
  if (!t.isFrameAllowed(frame, grant.origin)) {
    if (target.allFrames && frame.parent) {
      return null
    }
    throw deny(caller, grant)
  }
  const frameId = chromeFrameId(frame)
  const documentId = getBrowserExtensionDocumentId(frame)
  if (requestedDocs && !requestedDocs.has(documentId)) {
    throw new BrowserExtensionApiError(`No document with id ${documentId} in tab ${target.tabId}`)
  }
  return { frameId, documentId }
}

const isolatedBootCode = (extId: string, origin: string): string =>
  t.guardIife(
    `(${installIsolatedApi.toString()})(${JSON.stringify(extId)},${JSON.stringify(`chrome-extension://${extId}/`)},${JSON.stringify(t.UNSUPPORTED_KEY)},${JSON.stringify(t.UNSUPPORTED_API_MSG_PREFIX)},${JSON.stringify(t.UNSUPPORTED_API_MSG_SUFFIX)})`,
    origin
  )

function refuseUnsupportedApiValue(value: unknown): void {
  if (typeof value === 'string' && value.startsWith(t.UNSUPPORTED_PREFIX)) {
    throw new BrowserExtensionApiError(
      t.unsupportedApiMessage(value.slice(t.UNSUPPORTED_PREFIX.length))
    )
  }
}

function refuseUnsupportedApiError(err: unknown, isolated: boolean): void {
  if (err instanceof BrowserExtensionApiError) {
    throw err
  }
  const unsupportedMsg = isolated ? t.unsupportedApiErrorMessage(err) : null
  if (unsupportedMsg) {
    throw new BrowserExtensionApiError(unsupportedMsg)
  }
}

export async function executeActiveTabScript(
  caller: BrowserExtensionCaller,
  inj: ScriptInjection
): Promise<chrome.scripting.InjectionResult[]> {
  requireOneScriptSource(inj)
  const grant = t.requireActiveTabGrant(caller, inj.target.tabId)
  const { contents, origin } = grant
  const extId = caller.extension.id
  const iso = (inj.world ?? 'ISOLATED') === 'ISOLATED'
  const script =
    inj.files !== undefined
      ? t.wrapFilesWithOriginGuard(
          await t.readExtensionFiles(caller.extension, inj.files),
          origin,
          iso
        )
      : { code: t.buildFunctionCode(inj.funcSource ?? '', inj.args, origin, iso), url: '' }
  if (!t.grantMatches(caller, grant)) {
    throw deny(caller, grant)
  }
  const frames = t.resolveFrames(extId, contents, inj.target, origin)
  if (iso && frames.some((f) => f.parent)) {
    throw new BrowserExtensionApiError(
      'Isolated-world activeTab scripting into subframes is not supported.'
    )
  }
  const requestedDocs = inj.target.documentIds ? new Set(inj.target.documentIds) : null
  const race = <T>(p: Promise<T>) => t.raceTabLifetime(contents, p)
  const gesture = hasBrowserExtensionUserGesture(caller)
  const results: chrome.scripting.InjectionResult[] = []
  for (const frame of frames) {
    const admitted = admitFrame(caller, grant, inj.target, requestedDocs, frame)
    if (!admitted) {
      continue
    }
    const worldId = iso ? worldIdFor(caller.session, extId) : 0
    const bootCode = isolatedBootCode(extId, origin)
    let value: unknown = null
    let aborted =
      iso &&
      (await race(runIso(contents, worldId, bootCode, false)).then(
        (res) => res === t.ORIGIN_MISMATCH_SENTINEL || !t.grantMatches(caller, grant),
        () => true
      ))
    if (!aborted) {
      try {
        value = await race(
          iso
            ? runIso(contents, worldId, script.code, gesture, script.url || undefined)
            : frame.executeJavaScript(
                script.url ? `${script.code}\n//# sourceURL=${script.url}` : script.code,
                gesture
              )
        )
        if (value === t.ORIGIN_MISMATCH_SENTINEL) {
          aborted = true
        } else if (iso) {
          refuseUnsupportedApiValue(value)
        }
      } catch (err) {
        refuseUnsupportedApiError(err, iso)
        aborted = frame.isDestroyed() || contents.isDestroyed() || !t.grantMatches(caller, grant)
        value = null
      }
    }
    if (aborted) {
      if (inj.target.allFrames && frame.parent && t.grantMatches(caller, grant)) {
        continue
      }
      throw deny(caller, grant)
    }
    results.push({
      documentId: admitted.documentId,
      frameId: admitted.frameId,
      result: value === undefined ? null : value
    })
  }
  return results
}
export async function applyActiveTabCss(
  caller: BrowserExtensionCaller,
  inj: TargetFiles & { css?: string; origin?: 'AUTHOR' | 'USER' },
  mode: 'insert' | 'remove'
): Promise<void> {
  if ((inj.files !== undefined) === (inj.css !== undefined)) {
    throw new BrowserExtensionApiError("Exactly one of 'files' and 'css' must be specified.")
  }
  const grant = t.requireActiveTabGrant(caller, inj.target.tabId)
  const { contents, tabId, origin } = grant
  const payloads =
    inj.css !== undefined
      ? [inj.css]
      : (await t.readExtensionFiles(caller.extension, inj.files ?? [])).map((f) => f.code)
  if (!t.grantMatches(caller, grant)) {
    throw deny(caller, grant)
  }
  const frames = t.resolveFrames(caller.extension.id, contents, inj.target, origin)
  if (frames.length === 0) {
    return
  }
  if (frames.some((f) => f.parent)) {
    throw new BrowserExtensionApiError('activeTab CSS injection into subframes is not supported.')
  }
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
      const st = insertedCssByTabId.get(tabId) ?? { session: caller.session, entries: new Map() }
      const list = st.entries.get(id) ?? []
      list.push(key)
      insertedCssByTabId.set(tabId, (st.entries.set(id, list), st))
      continue
    }
    const state = insertedCssByTabId.get(tabId)
    const keys = state?.entries.get(id)
    if (state && keys) {
      const drop = new Set<string>()
      const res = await Promise.allSettled(
        [...keys].map((k) =>
          (contents.isDestroyed() ? Promise.resolve() : contents.removeInsertedCSS(k)).then(() =>
            drop.add(k)
          )
        )
      )
      if (insertedCssByTabId.get(tabId) === state) {
        const rest = (state.entries.get(id) ?? []).filter((k) => !drop.has(k))
        if (rest.length > 0 && !contents.isDestroyed()) {
          state.entries.set(id, rest)
        } else if ((state.entries.delete(id), state.entries.size === 0)) {
          insertedCssByTabId.delete(tabId)
        }
      }
      if (!contents.isDestroyed() && res.some((r) => r.status === 'rejected')) {
        throw new BrowserExtensionApiError('Could not remove inserted CSS.')
      }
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
