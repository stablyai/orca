import type { Root } from 'mdast'
import type { ChatPeople } from '#shared/connectors/slack-mention-tokens'
import type { NativeChatInvocations } from '#shared/native-chat/input/commands/native-chat-invocation-tokens'
import type { FileLinkExists } from '#shared/native-chat/file-access/native-chat-file-link-tree'
import type { ParsedTerminalFileLink } from '#shared/terminal/links/terminal-links'
import type { MobileMarkdownLinks } from '../links/mobile-markdown-links-context'

type FileLinkProbeState = 'plain' | 'confirmed' | 'fallback'
type FileLinkProbe = {
  readonly link: ParsedTerminalFileLink
  readonly state: FileLinkProbeState
}
type BaseTreeEntry = { readonly flags: number; readonly root: Root; readonly bytes: number }
type LinkedTreeEntry = {
  readonly variant: string
  readonly root: Root
  readonly probes: readonly FileLinkProbe[]
  readonly bytes: number
}

type SettledTreeCacheLimits = {
  readonly maxLinkedEntries?: number
  readonly maxBaseEntries?: number
  readonly maxEntryChars?: number
  readonly maxEntryProbes?: number
  readonly maxEntryBytes?: number
  readonly maxLinkedBytes?: number
  readonly maxBaseBytes?: number
}

type SettledVariantOptions = {
  readonly chatMath: boolean
  readonly documentImages: boolean
  readonly slackMentions: boolean
  readonly slackPeople: ChatPeople | null
  readonly invocations?: NativeChatInvocations | null
  readonly hasFileLinkExists: boolean
  readonly fileLinkRootName: string | undefined
  readonly githubRepo: MobileMarkdownLinks['githubRepo'] | undefined
  readonly emojiShortcodes: boolean
}

type SettledTreeResolveOptions = {
  readonly source: string
  readonly chatMath: boolean
  readonly documentImages: boolean
  readonly variant: string
  readonly fileLinkExists: FileLinkExists | undefined
  readonly fileLinkIsUnverified?: FileLinkExists
  readonly parse: () => Root
  readonly link: (
    tree: Root,
    exists: FileLinkExists | undefined,
    isUnverified?: FileLinkExists
  ) => void
}

type SettledTreeStoreOptions = {
  readonly source: string
  readonly variant: string
  readonly root: Root
}

type MobileMarkdownSettledCache = {
  readonly resolve: (options: SettledTreeResolveOptions) => Root
  readonly storeLinked: (options: SettledTreeStoreOptions) => void
}

type SourceLru<T extends { readonly bytes: number }> = {
  readonly get: (source: string) => T | undefined
  readonly touch: (source: string, entry: T) => void
  readonly set: (source: string, entry: T) => void
  readonly delete: (source: string) => void
}

const EMPTY_PROBES: readonly FileLinkProbe[] = []

const DEFAULT_MAX_LINKED_ENTRIES = 256
const DEFAULT_MAX_BASE_ENTRIES = 48
const DEFAULT_MAX_ENTRY_CHARS = 512_000
const DEFAULT_MAX_ENTRY_PROBES = 2_048
const DEFAULT_MAX_ENTRY_BYTES = 3_000_000
const DEFAULT_MAX_LINKED_BYTES = 6_500_000
const DEFAULT_MAX_BASE_BYTES = 3_500_000

// Nominal JS-heap weight (actual Hermes/JSC/V8 RSS varies ~1x-1.5x with position/math objects).
const ESTIMATED_BYTES_PER_CHAR = 4
const ESTIMATED_BYTES_PER_NODE = 200
const ESTIMATED_BYTES_PER_PROBE = 200

const identityIds = new WeakMap<object, number>()
let nextIdentityId = 1

function identityKey(value: object | null | undefined): number {
  if (!value) {
    return 0
  }
  const existing = identityIds.get(value)
  if (existing !== undefined) {
    return existing
  }
  const id = nextIdentityId
  nextIdentityId += 1
  identityIds.set(value, id)
  return id
}

function githubRepoKey(repo: MobileMarkdownLinks['githubRepo'] | undefined): string {
  if (!repo) {
    return '0'
  }
  if (repo === 'qualified-only') {
    return '1'
  }
  return `2\0${repo.host ?? ''}\0${repo.owner}\0${repo.repo}`
}

export function mobileMarkdownSettledVariantKey(options: SettledVariantOptions): string {
  const {
    chatMath,
    documentImages,
    slackMentions,
    slackPeople,
    invocations,
    hasFileLinkExists,
    fileLinkRootName,
    githubRepo,
    emojiShortcodes
  } = options
  const flags =
    (chatMath ? 1 : 0) |
    (documentImages ? 2 : 0) |
    (slackMentions ? 4 : 0) |
    (hasFileLinkExists ? 8 : 0) |
    (emojiShortcodes ? 16 : 0)
  const peopleId = slackMentions ? 0 : identityKey(slackPeople)
  const rootName = hasFileLinkExists ? (fileLinkRootName ?? '') : ''
  return `${flags}\0${peopleId}\0${identityKey(invocations)}\0${rootName.length}:${rootName}\0${githubRepoKey(githubRepo)}`
}

function cloneMdastValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneMdastValue)
  }
  if (value && typeof value === 'object') {
    const copy: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = key === 'position' ? entry : cloneMdastValue(entry)
    }
    return copy
  }
  return value
}

function cloneMdastRoot(root: Root): Root {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recursive structural clone preserves mdast Root shape
  return cloneMdastValue(root) as Root
}

function estimateTreeBytes(
  sourceLength: number,
  root: Root,
  probeCount: number,
  maxBytes: number
): number | null {
  const charBytes = sourceLength * ESTIMATED_BYTES_PER_CHAR
  const probeBytes = probeCount * ESTIMATED_BYTES_PER_PROBE
  const baseBytes = charBytes + probeBytes
  if (baseBytes >= maxBytes) {
    return null
  }
  const maxNodes = Math.floor((maxBytes - baseBytes) / ESTIMATED_BYTES_PER_NODE)
  let count = 0
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    count += 1
    if (count > maxNodes) {
      return null
    }
    if (node && typeof node === 'object') {
      if ('children' in node && Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i += 1) {
          stack.push(node.children[i])
        }
      }
      // Mobile `<details>` keeps `<summary>` phrasing nodes outside `children`.
      if ('summary' in node && Array.isArray(node.summary)) {
        for (let i = 0; i < node.summary.length; i += 1) {
          stack.push(node.summary[i])
        }
      }
    }
  }
  return baseBytes + count * ESTIMATED_BYTES_PER_NODE
}

function probeState(
  link: ParsedTerminalFileLink,
  exists: FileLinkExists,
  isUnverified?: FileLinkExists
): FileLinkProbeState {
  if (!exists(link)) {
    return 'plain'
  }
  return isUnverified?.(link) ? 'fallback' : 'confirmed'
}

function probesMatch(
  probes: readonly FileLinkProbe[],
  exists: FileLinkExists | undefined,
  isUnverified?: FileLinkExists
): boolean {
  if (probes.length === 0) {
    return true
  }
  if (!exists) {
    return false
  }
  for (let i = 0; i < probes.length; i += 1) {
    const probe = probes[i]
    if (!probe || probeState(probe.link, exists, isUnverified) !== probe.state) {
      return false
    }
  }
  return true
}

function recordFileLinkProbes(
  tree: Root,
  link: (root: Root, exists: FileLinkExists | undefined, isUnverified?: FileLinkExists) => void,
  fileLinkExists: FileLinkExists,
  fileLinkIsUnverified: FileLinkExists | undefined,
  maxProbes: number
): readonly FileLinkProbe[] | null {
  const probes: FileLinkProbe[] = []
  const seen = new Map<string, FileLinkProbeState>()
  let overflow = false
  const recordState = (candidate: ParsedTerminalFileLink): FileLinkProbeState => {
    if (overflow) {
      return probeState(candidate, fileLinkExists, fileLinkIsUnverified)
    }
    const line = candidate.line ?? ''
    const column = candidate.column ?? ''
    const key = `${candidate.pathText}\0${line}\0${column}\0${candidate.displayText}`
    const cached = seen.get(key)
    if (cached !== undefined) {
      return cached
    }
    const state = probeState(candidate, fileLinkExists, fileLinkIsUnverified)
    if (probes.length >= maxProbes) {
      overflow = true
      probes.length = 0
      seen.clear()
      return state
    }
    seen.set(key, state)
    probes.push({ link: candidate, state })
    return state
  }
  const recordExists: FileLinkExists = (candidate) => recordState(candidate) !== 'plain'
  const recordIsUnverified: FileLinkExists | undefined = fileLinkIsUnverified
    ? (candidate) => recordState(candidate) === 'fallback'
    : undefined
  link(tree, recordExists, recordIsUnverified)
  if (overflow) {
    return null
  }
  return probes.length === 0 ? EMPTY_PROBES : probes
}

function createSourceLru<T extends { readonly bytes: number }>(
  maxEntries: number,
  maxBytes: number
): SourceLru<T> {
  const entries = new Map<string, T>()
  let totalBytes = 0

  const remove = (source: string): void => {
    const prev = entries.get(source)
    if (!prev) {
      return
    }
    entries.delete(source)
    totalBytes -= prev.bytes
  }

  return {
    get: (source) => entries.get(source),
    touch: (source, entry) => {
      if (entries.get(source) !== entry) {
        return
      }
      entries.delete(source)
      entries.set(source, entry)
    },
    set: (source, entry) => {
      remove(source)
      if (entry.bytes > maxBytes || maxEntries <= 0) {
        return
      }
      entries.set(source, entry)
      totalBytes += entry.bytes
      while (entries.size > maxEntries || totalBytes > maxBytes) {
        const oldest = entries.entries().next().value
        if (!oldest) {
          break
        }
        entries.delete(oldest[0])
        totalBytes -= oldest[1].bytes
      }
    },
    delete: remove
  }
}

export function createMobileMarkdownSettledCache(
  limits: SettledTreeCacheLimits = {}
): MobileMarkdownSettledCache {
  const maxLinkedEntries = limits.maxLinkedEntries ?? DEFAULT_MAX_LINKED_ENTRIES
  const maxBaseEntries = limits.maxBaseEntries ?? DEFAULT_MAX_BASE_ENTRIES
  const maxEntryChars = limits.maxEntryChars ?? DEFAULT_MAX_ENTRY_CHARS
  const maxEntryProbes = limits.maxEntryProbes ?? DEFAULT_MAX_ENTRY_PROBES
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES
  const maxLinkedBytes = limits.maxLinkedBytes ?? DEFAULT_MAX_LINKED_BYTES
  const maxBaseBytes = limits.maxBaseBytes ?? DEFAULT_MAX_BASE_BYTES

  const linkedLimit = maxLinkedEntries > 0 ? Math.min(maxEntryBytes, maxLinkedBytes) : 0
  const baseLimit = maxBaseEntries > 0 ? Math.min(maxEntryBytes, maxBaseBytes) : 0
  const linkedLru = createSourceLru<LinkedTreeEntry>(maxLinkedEntries, maxLinkedBytes)
  const baseLru = createSourceLru<BaseTreeEntry>(maxBaseEntries, maxBaseBytes)

  const resolve = (options: SettledTreeResolveOptions): Root => {
    const {
      source,
      chatMath,
      documentImages,
      variant,
      fileLinkExists,
      fileLinkIsUnverified,
      parse,
      link
    } = options
    if (source.length > maxEntryChars) {
      const tree = parse()
      link(tree, fileLinkExists, fileLinkIsUnverified)
      return tree
    }

    const linkedHit = linkedLru.get(source)
    if (
      linkedHit &&
      linkedHit.variant === variant &&
      probesMatch(linkedHit.probes, fileLinkExists, fileLinkIsUnverified)
    ) {
      linkedLru.touch(source, linkedHit)
      return linkedHit.root
    }

    const baseFlags = (chatMath ? 1 : 0) | (documentImages ? 2 : 0)
    const baseHit = baseLru.get(source)
    let tree: Root
    if (baseHit && baseHit.flags === baseFlags) {
      baseLru.touch(source, baseHit)
      tree = cloneMdastRoot(baseHit.root)
    } else {
      const base = parse()
      const baseBytes = estimateTreeBytes(source.length, base, 0, baseLimit)
      if (baseBytes !== null) {
        baseLru.set(source, { flags: baseFlags, root: base, bytes: baseBytes })
        tree = cloneMdastRoot(base)
      } else {
        baseLru.delete(source)
        tree = base
      }
    }

    let probes: readonly FileLinkProbe[] | null = EMPTY_PROBES
    if (fileLinkExists) {
      probes = recordFileLinkProbes(
        tree,
        link,
        fileLinkExists,
        fileLinkIsUnverified,
        maxEntryProbes
      )
    } else {
      link(tree, undefined, undefined)
    }
    if (probes === null) {
      linkedLru.delete(source)
      return tree
    }

    const linkedBytes = estimateTreeBytes(source.length, tree, probes.length, linkedLimit)
    if (linkedBytes !== null) {
      linkedLru.set(source, { variant, root: tree, probes, bytes: linkedBytes })
    } else {
      linkedLru.delete(source)
    }
    return tree
  }

  const storeLinked = (options: SettledTreeStoreOptions): void => {
    const { source, variant, root } = options
    if (source.length > maxEntryChars) {
      linkedLru.delete(source)
      return
    }
    const linkedBytes = estimateTreeBytes(source.length, root, 0, linkedLimit)
    if (linkedBytes !== null) {
      linkedLru.set(source, { variant, root, probes: EMPTY_PROBES, bytes: linkedBytes })
    } else {
      linkedLru.delete(source)
    }
  }

  return { resolve, storeLinked }
}
