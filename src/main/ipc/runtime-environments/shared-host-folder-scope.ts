// Value-driven shared-host folder identity seam:
// - Outbound (transport seam, all callers): strips `shared~<shareId>~`, re-signs agentSession
//   create/ensure/attach fingerprints, and trips if any scoped id remains.
// - Inbound (window delivery only): learns raw folder ids by value and rewrites them for windows.
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import { subscribeRemoteRuntimeTransport } from '../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  parsePersonWorkspaceKey,
  personWorkspaceKey
} from '../../../shared/workspace/identity/person-workspace-key'
import {
  parseSharedFolderWorkspaceId,
  sharedFolderWorkspaceId,
  shareIdOfSharedSelector
} from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { teammateViewKeyOf } from '../../../shared/workspace/identity/teammate-view-owner-name'
import { resignSwappedAgentSessionFingerprint } from './teammate-view/teammate-view-call-fingerprint'

const SCOPED_LEAK_PATTERN = /(?:^|[:/|])shared~[A-Za-z0-9_-]{1,128}~[^\s]/
const PERSON_PREFIXES = ['teammate-view:', 'owner-view:', 'id:', ''] as const
const FOLDER_PREFIXES = ['id:folder:', 'folder:', ''] as const
const knownRawFolderIdsByShare = new Map<string, Set<string>>()
const MAX_TRACKED_SHARES = 64
const MAX_TRACKED_FOLDERS_PER_SHARE = 512

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype

const isScopedLeak = (value: string): boolean =>
  value.includes('shared~') && !/\s/.test(value) && SCOPED_LEAK_PATTERN.test(value)

function rememberRaw(shareId: string, raw: unknown): void {
  if (typeof raw !== 'string' || !raw || /\s/.test(raw) || parseSharedFolderWorkspaceId(raw)) {
    return
  }
  const existing = knownRawFolderIdsByShare.get(shareId)
  const known = existing ?? new Set<string>()
  // Refresh LRU order on both the share map and per-share folder set.
  if (existing) {
    knownRawFolderIdsByShare.delete(shareId)
  } else if (knownRawFolderIdsByShare.size >= MAX_TRACKED_SHARES) {
    const oldestShare = knownRawFolderIdsByShare.keys().next().value
    if (oldestShare !== undefined) {
      knownRawFolderIdsByShare.delete(oldestShare)
    }
  }
  if (known.has(raw)) {
    known.delete(raw)
  } else if (known.size >= MAX_TRACKED_FOLDERS_PER_SHARE) {
    const oldestRaw = known.values().next().value
    if (oldestRaw !== undefined) {
      known.delete(oldestRaw)
    }
  }
  known.add(raw)
  knownRawFolderIdsByShare.set(shareId, known)
}

function rewriteStructuredToken(
  value: string,
  rewriteId: (id: string, prefixed: boolean) => string | null
): string {
  if (!value || /\s/.test(value)) {
    return value
  }
  for (const prefix of FOLDER_PREFIXES) {
    const body = !prefix ? value : value.startsWith(prefix) ? value.slice(prefix.length) : null
    const next = body !== null ? rewriteId(body, prefix.length > 0) : null
    if (next !== null) {
      return `${prefix}${next}`
    }
  }
  for (const prefix of PERSON_PREFIXES) {
    const rest = !prefix ? value : value.startsWith(prefix) ? value.slice(prefix.length) : null
    const ref = rest?.startsWith('person:') ? parsePersonWorkspaceKey(rest) : null
    const next = ref ? rewriteId(ref.folderWorkspaceId, true) : null
    if (ref && next !== null) {
      return `${prefix}${personWorkspaceKey({ ...ref, folderWorkspaceId: next })}`
    }
  }
  if (value.startsWith('peer-view:')) {
    const slash = value.indexOf('/')
    const ref = slash > 10 ? parsePersonWorkspaceKey(value.slice(slash + 1)) : null
    const next = ref ? rewriteId(ref.folderWorkspaceId, true) : null
    if (ref && next !== null) {
      return `${value.slice(0, slash + 1)}${personWorkspaceKey({ ...ref, folderWorkspaceId: next })}`
    }
  }
  const bar = value.indexOf('|')
  if (bar > 0 && parseExecutionHostId(value.slice(0, bar))) {
    const right = value.slice(bar + 1)
    const nextRight = rewriteStructuredToken(right, rewriteId)
    return nextRight === right ? value : `${value.slice(0, bar)}|${nextRight}`
  }
  return value
}

function unscopeStringForShare(shareId: string, value: string): string {
  if (!value.includes('shared~') || /\s/.test(value)) {
    return value
  }
  const escaped = `shared~${shareId}~`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return value.replace(
    new RegExp(`(^|[:/|])${escaped}([^\\s:/|]+)`, 'g'),
    (_m, lead: string, raw: string) => {
      rememberRaw(shareId, raw)
      return `${lead}${raw}`
    }
  )
}

function mapStringsAndKeys(value: unknown, rewrite: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return rewrite(value)
  }
  if (Array.isArray(value)) {
    const next = value.map((item) => mapStringsAndKeys(item, rewrite))
    return next.some((item, i) => item !== value[i]) ? next : value
  }
  if (!isPlainObject(value)) {
    return value
  }
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    const nextKey = rewrite(key)
    const nextItem = mapStringsAndKeys(item, rewrite)
    changed ||= nextKey !== key || nextItem !== item
    next[nextKey] = nextItem
  }
  return changed ? next : value
}

function learnInboundRawIds(
  shareId: string,
  selector: string,
  method: string,
  result: unknown
): void {
  const viewKey = teammateViewKeyOf(selector)
  const scoped = viewKey
    ? parseSharedFolderWorkspaceId(parsePersonWorkspaceKey(viewKey)?.folderWorkspaceId)
    : null
  if (scoped?.shareId === shareId) {
    rememberRaw(shareId, scoped.rawFolderId)
  }
  if (method.startsWith('files.')) {
    return
  }
  if (isPlainObject(result)) {
    for (const bot of Array.isArray(result.bots) ? result.bots : [result.bot]) {
      if (isPlainObject(bot)) {
        rememberRaw(shareId, bot.folderWorkspaceId)
      }
    }
    for (const folder of Array.isArray(result.folderWorkspaces)
      ? result.folderWorkspaces
      : [result.folderWorkspace]) {
      if (isPlainObject(folder)) {
        rememberRaw(shareId, folder.id)
      }
    }
  }
  mapStringsAndKeys(result, (text) => {
    rewriteStructuredToken(text, (id, prefixed) => {
      if (prefixed) {
        rememberRaw(shareId, id)
      }
      return null
    })
    return text
  })
}

/** Strips `shared~<shareId>~`, re-signs agentSession fingerprints, and trips on any leaked scoped id. */
export function prepareSharedHostOutboundParams(
  selector: string,
  method: string,
  params: unknown
): unknown {
  const shareId = shareIdOfSharedSelector(selector)
  let leaked = ''
  const unscoped =
    params === undefined
      ? undefined
      : mapStringsAndKeys(params, (text) => {
          const next = shareId ? unscopeStringForShare(shareId, text) : text
          if (!leaked && isScopedLeak(next)) {
            leaked = next
          }
          return next
        })
  const outbound = shareId
    ? resignSwappedAgentSessionFingerprint(method, params, unscoped)
    : unscoped
  if (leaked) {
    const error = new Error(
      `[shared-host-folder-scope] Refused outgoing scoped folder id on ${method} (${selector}): ${leaked}`
    )
    if (
      process.env.VITEST ||
      process.env.NODE_ENV === 'test' ||
      process.env.NODE_ENV === 'development' ||
      process.defaultApp
    ) {
      throw error
    }
    console.error(error.message)
  }
  return outbound
}

/** Subscribes on the raw transport after un-scoping params, guarding any follow-up `sendRequest` calls. */
export async function subscribePreparedRemoteRuntimeTransport<TResult>(
  selector: string,
  ...[connection, method, params, timeoutMs, callbacks, options]: Parameters<
    typeof subscribeRemoteRuntimeTransport<TResult>
  >
): ReturnType<typeof subscribeRemoteRuntimeTransport<TResult>> {
  const rawParams = prepareSharedHostOutboundParams(selector, method, params)
  const sub = await subscribeRemoteRuntimeTransport(
    connection,
    method,
    rawParams,
    timeoutMs,
    callbacks,
    options
  )
  const send = sub.sendRequest
  return send
    ? {
        ...sub,
        sendRequest: (reqMethod, reqParams, reqTimeoutMs) =>
          send(
            reqMethod,
            prepareSharedHostOutboundParams(selector, reqMethod, reqParams),
            reqTimeoutMs
          )
      }
    : sub
}

/** Scopes a shared host's inbound response or stream frame for window delivery only. */
export function scopeSharedHostWindowResponse<T>(
  selector: string,
  method: string,
  response: RuntimeRpcResponse<T>
): RuntimeRpcResponse<T> {
  const shareId = response.ok ? shareIdOfSharedSelector(selector) : null
  if (!response.ok || !shareId) {
    return response
  }
  learnInboundRawIds(shareId, selector, method, response.result)
  const known = knownRawFolderIdsByShare.get(shareId)
  if (!known?.size) {
    return response
  }
  const scoped = mapStringsAndKeys(response.result, (text) =>
    rewriteStructuredToken(text, (id) =>
      known.has(id) ? sharedFolderWorkspaceId(shareId, id) : null
    )
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: value-preserving string/key rewrite retains T's shape.
  return scoped === response.result ? response : { ...response, result: scoped as T }
}
