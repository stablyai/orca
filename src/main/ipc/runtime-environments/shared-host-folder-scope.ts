// Value-driven shared-host folder identity seam:
// - Outbound (transport seam, all callers): strips `shared~<shareId>~`, re-signs agentSession
//   create/ensure/attach fingerprints, and trips if any scoped id remains.
// - Inbound (window delivery only): rewrites known raw folder ids by value; main observers stay raw.
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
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
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import { resignSwappedAgentSessionFingerprint } from './teammate-view/teammate-view-call-fingerprint'

const SCOPED_LEAK_PATTERN = /(?:^|[:/|])shared~[A-Za-z0-9_-]{1,128}~[^\s]/
const PERSON_PREFIXES = ['teammate-view:', 'owner-view:', 'id:', ''] as const
const FOLDER_PREFIXES = ['id:folder:', 'folder:', ''] as const
const knownRawFolderIdsByShare = new Map<string, Set<string>>()

export class SharedFolderScopeLeakError extends Error {
  constructor(
    readonly selector: string,
    readonly method: string,
    readonly leakedValue: string
  ) {
    super(
      `[shared-host-folder-scope] Refused outgoing scoped folder id on ${method} (${selector}): ${leakedValue}`
    )
    this.name = 'SharedFolderScopeLeakError'
  }
}

const isStrictLeakTripwire = (): boolean =>
  process.env.VITEST === 'true' ||
  process.env.NODE_ENV === 'test' ||
  process.env.NODE_ENV === 'development' ||
  process.env.ELECTRON_RENDERER_URL !== undefined ||
  process.defaultApp === true

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype

function rememberRaw(shareId: string, raw: unknown): void {
  if (typeof raw !== 'string' || !raw || /\s/.test(raw) || parseSharedFolderWorkspaceId(raw)) {
    return
  }
  const known = knownRawFolderIdsByShare.get(shareId) ?? new Set<string>()
  known.add(raw)
  knownRawFolderIdsByShare.set(shareId, known)
}

function rememberSelector(shareId: string, selector: string): void {
  const key = teammateViewKeyOf(selector)
  const ref = key ? parsePersonWorkspaceKey(key) : null
  const scoped = ref ? parseSharedFolderWorkspaceId(ref.folderWorkspaceId) : null
  if (scoped?.shareId === shareId) {
    rememberRaw(shareId, scoped.rawFolderId)
  }
}

function rememberFolderKey(shareId: string, value: unknown): void {
  if (typeof value !== 'string' || !value || /\s/.test(value)) {
    return
  }
  const bar = value.indexOf('|')
  const part = bar > 0 && parseExecutionHostId(value.slice(0, bar)) ? value.slice(bar + 1) : value
  rememberRaw(shareId, folderIdOfSelector(part))
}

function seedInboundRawIds(
  shareId: string,
  selector: string,
  method: string,
  result: unknown
): void {
  rememberSelector(shareId, selector)
  if (!isPlainObject(result)) {
    return
  }
  const eachObj = (list: unknown, fn: (item: Record<string, unknown>) => void): void => {
    if (Array.isArray(list)) {
      list.filter(isPlainObject).forEach(fn)
    }
  }
  if (method === 'bots.list') {
    eachObj(result.bots, (bot) => rememberRaw(shareId, bot.folderWorkspaceId))
  }
  eachObj(result.folderWorkspaces, (folder) => rememberRaw(shareId, folder.id))
  eachObj([result.bot], (bot) => rememberRaw(shareId, bot.folderWorkspaceId))
  eachObj([result.folderWorkspace], (folder) => rememberRaw(shareId, folder.id))
  eachObj([result, result.layout, result.set], (obj) => {
    for (const f of ['worktree', 'worktreeId', 'workspaceId', 'key', 'id'] as const) {
      rememberFolderKey(shareId, obj[f])
    }
  })
  for (const list of [result.snapshots, result.workspaces, result.records, result.worktrees]) {
    eachObj(list, (entry) => {
      rememberFolderKey(shareId, entry.worktree)
      rememberFolderKey(shareId, entry.key)
      rememberFolderKey(shareId, entry.parentWorkspaceKey)
      eachObj([entry.layout, entry.workspaceLineage], (sub) => {
        rememberFolderKey(shareId, sub.worktreeId)
        rememberFolderKey(shareId, sub.parentWorkspaceKey)
      })
    })
  }
}

function rewriteStructuredToken(value: string, rewriteId: (id: string) => string | null): string {
  if (!value || /\s/.test(value)) {
    return value
  }
  for (const prefix of FOLDER_PREFIXES) {
    const body = !prefix ? value : value.startsWith(prefix) ? value.slice(prefix.length) : null
    const next = body !== null ? rewriteId(body) : null
    if (next !== null) {
      return `${prefix}${next}`
    }
  }
  for (const prefix of PERSON_PREFIXES) {
    const rest = !prefix ? value : value.startsWith(prefix) ? value.slice(prefix.length) : null
    const ref = rest?.startsWith('person:') ? parsePersonWorkspaceKey(rest) : null
    const next = ref ? rewriteId(ref.folderWorkspaceId) : null
    if (ref && next !== null) {
      return `${prefix}${personWorkspaceKey({ ...ref, folderWorkspaceId: next })}`
    }
  }
  if (value.startsWith('peer-view:')) {
    const slash = value.indexOf('/')
    const ref = slash > 10 ? parsePersonWorkspaceKey(value.slice(slash + 1)) : null
    const next = ref ? rewriteId(ref.folderWorkspaceId) : null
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
  const rewritten = rewriteStructuredToken(value, (id) => {
    const parsed = parseSharedFolderWorkspaceId(id)
    if (parsed?.shareId !== shareId) {
      return null
    }
    rememberRaw(shareId, parsed.rawFolderId)
    return parsed.rawFolderId
  })
  if (rewritten !== value) {
    return rewritten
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

function findScopedFolderIdLeak(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.includes('shared~') && !/\s/.test(value) && SCOPED_LEAK_PATTERN.test(value)
      ? value
      : null
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findScopedFolderIdLeak(item)
      if (found !== null) {
        return found
      }
    }
    return null
  }
  if (!isPlainObject(value)) {
    return null
  }
  for (const [key, item] of Object.entries(value)) {
    const leak = findScopedFolderIdLeak(key) ?? findScopedFolderIdLeak(item)
    if (leak !== null) {
      return leak
    }
  }
  return null
}

/** Strips `shared~<shareId>~`, re-signs agentSession fingerprints, and trips on any leaked scoped id. */
export function prepareSharedHostOutboundParams(
  selector: string,
  method: string,
  params: unknown
): unknown {
  const shareId = shareIdOfSharedSelector(selector)
  let outbound = params
  if (shareId) {
    rememberSelector(shareId, selector)
    if (params !== undefined) {
      const unscoped = mapStringsAndKeys(params, (text) => unscopeStringForShare(shareId, text))
      outbound = resignSwappedAgentSessionFingerprint(method, params, unscoped)
    }
  }
  const leaked = findScopedFolderIdLeak(outbound)
  if (leaked !== null) {
    const error = new SharedFolderScopeLeakError(selector, method, leaked)
    if (isStrictLeakTripwire()) {
      throw error
    }
    console.error(error.message)
  }
  return outbound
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
  seedInboundRawIds(shareId, selector, method, response.result)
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

export function clearSharedHostFolderScopeState(shareId?: string): void {
  if (shareId === undefined) {
    knownRawFolderIdsByShare.clear()
  } else {
    knownRawFolderIdsByShare.delete(shareId)
  }
}
