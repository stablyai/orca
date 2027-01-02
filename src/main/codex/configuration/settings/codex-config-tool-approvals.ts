import { isDeepStrictEqual } from 'node:util'
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseTomlKeyPath, parseTomlTableHeaderPath } from '../toml/config-toml-key-path'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../toml/config-toml-line-scan'
import { joinTomlBlocks } from '../toml/config-toml-runtime-owned-sections'

// Codex saves "don't ask again" for a tool as `approval_mode = "approve"` in
// [mcp_servers.<server>.tools.<tool>] or [apps.<connector>.tools.<tool>].
const TOOL_OWNER_ROOTS = ['mcp_servers', 'apps'] as const

type ToolApproval = {
  root: (typeof TOOL_OWNER_ROOTS)[number]
  owner: string
  tool: string
  /** Canonical table header; also the approval's identity in the baseline. */
  header: string
}

// Keys that do not change what an approved tool does.
const IDENTITY_NEUTRAL_KEYS = new Set([
  'tools',
  'enabled',
  'startup_timeout_sec',
  'startup_timeout_ms',
  'tool_timeout_sec'
])

/**
 * The approvals to record as coming from `~/.codex`. One recorded earlier stays listed while the home
 * still holds it: a one-way refresh can keep a server that `~/.codex` removed, approvals included.
 * Null when a config cannot be parsed, so the source of its approvals is unknown.
 */
export function readMirroredToolApprovals(
  systemConfig: string,
  nextConfig: string,
  previouslyMirrored?: ReadonlySet<string> | null
): ReadonlySet<string> | null {
  const provided = readToolApprovalHeaders(systemConfig)
  const held = readToolApprovalHeaders(nextConfig)
  return provided && held && provided.union((previouslyMirrored ?? held).intersection(held))
}

function readToolApprovalHeaders(config: string): ReadonlySet<string> | null {
  if (!mayHoldToolApproval(config)) {
    return new Set()
  }
  const parsed = parseConfig(config)
  return parsed && new Set(listToolApprovals(parsed).map(({ header }) => header))
}

/**
 * Append the approvals Codex saved in this home to its next config. `~/.codex` wins for any tool it
 * sets, and an approval it once provided ends with it. A null or absent record keeps nothing:
 * without it, an approval withdrawn in `~/.codex` looks like the home's own.
 */
export function carryToolApprovals(
  nextConfig: string,
  runtimeConfig: string,
  systemConfig: string,
  previouslyMirrored: ReadonlySet<string> | null | undefined
): string {
  if (!previouslyMirrored || !mayHoldToolApproval(runtimeConfig)) {
    return nextConfig
  }
  const runtime = parseConfig(runtimeConfig)
  const system = runtime && parseConfig(systemConfig)
  if (!system) {
    return nextConfig
  }
  const assigned = readAssignedPaths(systemConfig)
  const headers = listToolApprovals(runtime)
    .filter(
      (approval) =>
        !previouslyMirrored.has(approval.header) &&
        systemAllowsApproval(system, runtime, approval) &&
        // Codex rejects the whole file if a table header extends an inline table.
        ![1, 2, 3, 4].some((length) => assigned.has(approvalPathKey(approval, length)))
    )
    .map(({ header }) => header)
    .toSorted()
  return headers.length === 0
    ? nextConfig
    : joinTomlBlocks([
        nextConfig,
        ...headers.map((header) => `[${header}]\napproval_mode = "approve"`)
      ])
}

/**
 * For seeding an empty `~/.codex` from a managed home: its approvals must not reach other homes.
 * Other settings stay as written, except that an inline table around an approval becomes a table.
 * `dropped` limits this to the listed approvals.
 */
export function withoutToolApprovals(config: string, dropped?: ReadonlySet<string>): string {
  const parsed = mayHoldToolApproval(config) ? parseConfig(config) : null
  const approvals = (parsed ? listToolApprovals(parsed) : []).filter(
    ({ header }) => !dropped || dropped.has(header)
  )
  if (approvals.length === 0) {
    return config
  }
  // Path prefixes of the approvals; a statement at one of them holds an approval.
  const holders = new Set<string>()
  const emptiedTables = new Set<string>()
  for (const approval of approvals) {
    const tools = toolsOf(parsed, approval)
    const tool = childRecord(tools, approval.tool)
    delete tool.approval_mode
    if (Object.keys(tool).length === 0) {
      delete tools[approval.tool]
      emptiedTables.add(approvalPathKey(approval, 4))
    }
    for (const length of [1, 2, 3, 4, 5]) {
      holders.add(approvalPathKey(approval, length))
    }
  }
  const lines = withoutByteOrderMark(config).split('\n')
  const kept: string[] = []
  const rewritten: string[] = []
  let table: string[] = []
  let state = createTomlLineScanState()
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const structural = isTomlStructuralLine(state)
    const header = structural ? getTomlTableHeader(line) : null
    const key = structural && !header ? parseTomlKeyPath(line) : null
    if (header) {
      table = parseTomlTableHeaderPath(header)?.segments ?? []
      if (emptiedTables.has(JSON.stringify(table))) {
        continue
      }
    } else if (key && line[key.end] === '=') {
      const path = [...table, ...key.segments]
      if (holders.has(JSON.stringify(path))) {
        // An inline table may span lines; the added newline completes a CRLF.
        const start = index
        while (
          index < lines.length &&
          !parseConfig(`${lines.slice(start, index + 1).join('\n')}\n`)
        ) {
          index += 1
        }
        const rest = path.reduce<unknown>(
          (value, segment) => (isPlainRecord(value) ? value[segment] : undefined),
          parsed
        )
        if (isPlainRecord(rest) && Object.keys(rest).length > 0) {
          rewritten.push(
            stringifyToml(
              path.reduceRight<unknown>((value, segment) => ({ [segment]: value }), rest)
            )
          )
        }
        continue
      }
    }
    kept.push(line)
    state = updateTomlLineScanState(state, line)
  }
  return [kept.join('\n'), ...rewritten].join('\n')
}

function systemAllowsApproval(
  system: Record<string, unknown>,
  runtime: Record<string, unknown>,
  approval: ToolApproval
): boolean {
  const { root, owner, tool } = approval
  const systemOwner = childRecord(childRecord(system, root), owner)
  const runtimeOwner = childRecord(childRecord(runtime, root), owner)
  const systemTools = toolsOf(system, approval)
  if (
    Object.hasOwn(systemTools, tool) ||
    // The sync drops what this home turned off; its approval would then run without asking.
    (runtimeOwner.enabled === false && systemOwner.enabled !== false)
  ) {
    return false
  }
  if (root === 'mcp_servers') {
    // Codex rejects a server that has only tool settings.
    if (!Object.hasOwn(systemOwner, 'command') && !Object.hasOwn(systemOwner, 'url')) {
      return false
    }
  } else if (
    !isPlainApproval(toolsOf(runtime, approval)[tool]) ||
    // Codex also matches connector tools by title, and a table by name would hide that setting.
    !Object.values(systemTools).every(isPlainApproval) ||
    // Any table for a connector turns it on, overriding an off default.
    (!Object.hasOwn(childRecord(system, root), owner) &&
      childRecord(childRecord(system, root), '_default').enabled === false)
  ) {
    return false
  }
  // The home's copy is what the user approved; a changed definition must ask again.
  return isDeepStrictEqual(ownerIdentity(runtimeOwner), ownerIdentity(systemOwner))
}

function listToolApprovals(config: Record<string, unknown>): ToolApproval[] {
  return TOOL_OWNER_ROOTS.flatMap((root) =>
    Object.keys(childRecord(config, root)).flatMap((owner) => {
      const tools = toolsOf(config, { root, owner })
      return Object.keys(tools)
        .filter((tool) => childRecord(tools, tool).approval_mode === 'approve')
        .map((tool) => ({
          root,
          owner,
          tool,
          header: [root, owner, 'tools', tool].map(formatTomlKey).join('.')
        }))
    })
  )
}

function isPlainApproval(tool: unknown): boolean {
  return isDeepStrictEqual(Object.entries(tool ?? {}), [['approval_mode', 'approve']])
}

function ownerIdentity(owner: Record<string, unknown>): Map<string, unknown> {
  return new Map(Object.entries(owner).filter(([key]) => !IDENTITY_NEUTRAL_KEYS.has(key)))
}

function toolsOf(
  config: Record<string, unknown> | null,
  { root, owner }: Pick<ToolApproval, 'root' | 'owner'>
): Record<string, unknown> {
  return childRecord(childRecord(childRecord(config, root), owner), 'tools')
}

// Own keys only: a server may be called "constructor".
function childRecord(parent: Record<string, unknown> | null, key: string): Record<string, unknown> {
  const child = parent && Object.hasOwn(parent, key) ? parent[key] : null
  return isPlainRecord(child) ? child : {}
}

/** Paths given a value (`a.b = 1` under `[t]` is t.a.b); tables opened by a header are not listed. */
function readAssignedPaths(config: string): ReadonlySet<string> {
  const assigned = new Set<string>()
  let table: string[] = []
  let state = createTomlLineScanState()
  for (const line of withoutByteOrderMark(config).split('\n')) {
    if (isTomlStructuralLine(state)) {
      const header = getTomlTableHeader(line)
      const key = header ? null : parseTomlKeyPath(line)
      if (header) {
        table = parseTomlTableHeaderPath(header)?.segments ?? []
      } else if (key && line[key.end] === '=') {
        assigned.add(JSON.stringify([...table, ...key.segments]))
      }
    }
    state = updateTomlLineScanState(state, line)
  }
  return assigned
}

function approvalPathKey({ root, owner, tool }: ToolApproval, length: number): string {
  return JSON.stringify([root, owner, 'tools', tool, 'approval_mode'].slice(0, length))
}

function formatTomlKey(key: string): string {
  // JSON escapes are valid in TOML, which also forbids a raw DEL.
  return /^[A-Za-z0-9_-]+$/.test(key)
    ? key
    : JSON.stringify(key).replaceAll('\u007f', String.raw`\u007f`)
}

// Skips parsing for most configs; an escaped spelling of the key still counts.
function mayHoldToolApproval(config: string): boolean {
  return /approval_mode|\\[ux]/i.test(config)
}

function parseConfig(config: string): Record<string, unknown> | null {
  try {
    return parseToml(withoutByteOrderMark(config), { integersAsBigInt: 'asNeeded' })
  } catch {
    return null
  }
}
