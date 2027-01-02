import { BrowserError } from '../../browser-error'
import { isPlainRecord } from '#shared/validation/plain-record'

export const PASSWORD_VALUE_MASK = '\u2022'.repeat(8)

const ACCESSIBILITY_TREE_METHODS = new Set([
  'Accessibility.getFullAXTree',
  'Accessibility.getPartialAXTree',
  'Accessibility.queryAXTree',
  'Accessibility.getChildAXNodes',
  'Accessibility.getAXNodeAndAncestors'
])

// Blink masks password inputs with U+2022; cover CSS text-security glyphs too.
const BULLET_ONLY_PATTERN = /^[\u2022\u25CF\u25E6\u25A0]+$/
const MAX_DESCRIBE_CONCURRENCY = 8
const MAX_PASSWORD_CANDIDATES = 128

export function isAccessibilityTreeMethod(method: string): boolean {
  return ACCESSIBILITY_TREE_METHODS.has(method)
}

function isPasswordInputDescribeNodeResult(raw: unknown): boolean {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.node)) {
    return false
  }
  const localName =
    typeof raw.node.localName === 'string'
      ? raw.node.localName.toLowerCase()
      : typeof raw.node.nodeName === 'string'
        ? raw.node.nodeName.toLowerCase()
        : ''
  if (localName !== 'input') {
    return false
  }
  const attrs = raw.node.attributes
  if (!Array.isArray(attrs)) {
    return false
  }
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    const name = attrs[i]
    const value = attrs[i + 1]
    if (
      typeof name === 'string' &&
      typeof value === 'string' &&
      name.toLowerCase() === 'type' &&
      value.toLowerCase() === 'password'
    ) {
      return true
    }
  }
  return false
}

function isNonEmptyBulletString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && BULLET_ONLY_PATTERN.test(value)
}

function readAxStringValue(prop: unknown): string | null {
  return isPlainRecord(prop) && typeof prop.value === 'string' ? prop.value : null
}

function axValueNeedsMask(prop: unknown): boolean {
  const value = readAxStringValue(prop)
  return value !== null && isNonEmptyBulletString(value) && value !== PASSWORD_VALUE_MASK
}

function axNameNeedsMask(nameProp: unknown): boolean {
  if (axValueNeedsMask(nameProp)) {
    return true
  }
  if (!isPlainRecord(nameProp) || !Array.isArray(nameProp.sources)) {
    return false
  }
  return nameProp.sources.some((source) => isPlainRecord(source) && axValueNeedsMask(source.value))
}

// Iterative O(N) memoized check: each node is expanded at most once across the entire tree.
function createSubtreeNeedsMaskChecker(
  nodeById: Map<string, Record<string, unknown>>
): (root: Record<string, unknown>) => boolean {
  const memo = new Map<string, boolean>()
  const active = new Set<string>()
  const checkId = (startId: string): boolean => {
    if (memo.has(startId)) {
      return memo.get(startId) === true
    }
    const stack: { id: string; expanded: boolean }[] = [{ id: startId, expanded: false }]
    while (stack.length > 0) {
      const frame = stack.at(-1)
      if (!frame || memo.has(frame.id)) {
        stack.pop()
        continue
      }
      const node = nodeById.get(frame.id)
      const childIds = Array.isArray(node?.childIds) ? node.childIds : []
      if (!node) {
        memo.set(frame.id, false)
        stack.pop()
      } else if (!frame.expanded) {
        if (axNameNeedsMask(node.name) || axValueNeedsMask(node.value)) {
          memo.set(frame.id, true)
          stack.pop()
          continue
        }
        frame.expanded = true
        active.add(frame.id)
        for (const childId of childIds) {
          if (typeof childId === 'string' && !memo.has(childId) && !active.has(childId)) {
            stack.push({ id: childId, expanded: false })
          }
        }
      } else {
        active.delete(frame.id)
        memo.set(
          frame.id,
          childIds.some((childId) => typeof childId === 'string' && memo.get(childId) === true)
        )
        stack.pop()
      }
    }
    return memo.get(startId) === true
  }
  return (root) =>
    axValueNeedsMask(root.value) ||
    (Array.isArray(root.childIds) &&
      root.childIds.some((childId) => typeof childId === 'string' && checkId(childId)))
}

function markDescendants(
  root: Record<string, unknown>,
  nodeById: Map<string, Record<string, unknown>>,
  marked: Set<string>
): void {
  const queue: string[] = []
  const enqueue = (childIds: unknown): void => {
    if (!Array.isArray(childIds)) {
      return
    }
    for (const id of childIds) {
      if (typeof id === 'string' && !marked.has(id)) {
        marked.add(id)
        queue.push(id)
      }
    }
  }
  enqueue(root.childIds)
  for (let i = 0; i < queue.length; i += 1) {
    enqueue(nodeById.get(queue[i])?.childIds)
  }
}

function maskAxStringProp(prop: unknown): unknown {
  if (!axValueNeedsMask(prop) || !isPlainRecord(prop)) {
    return prop
  }
  return { ...prop, value: PASSWORD_VALUE_MASK }
}

function maskAxNameProp(nameProp: unknown): unknown {
  if (!isPlainRecord(nameProp) || !axNameNeedsMask(nameProp)) {
    return nameProp
  }
  const nextValue = axValueNeedsMask(nameProp) ? PASSWORD_VALUE_MASK : nameProp.value
  const nextSources = Array.isArray(nameProp.sources)
    ? nameProp.sources.map((source) =>
        isPlainRecord(source) && axValueNeedsMask(source.value)
          ? { ...source, value: maskAxStringProp(source.value) }
          : source
      )
    : nameProp.sources
  return {
    ...nameProp,
    value: nextValue,
    ...(Array.isArray(nameProp.sources) ? { sources: nextSources } : {})
  }
}

type MaskCandidate = { node: Record<string, unknown>; backendNodeId: number }

function nodesShowingBullets(nodes: readonly unknown[]): MaskCandidate[] {
  const candidates: MaskCandidate[] = []
  for (const rawNode of nodes) {
    if (!isPlainRecord(rawNode)) {
      continue
    }
    const rawValue = readAxStringValue(rawNode.value)
    if (
      rawValue !== null &&
      isNonEmptyBulletString(rawValue) &&
      typeof rawNode.backendDOMNodeId === 'number'
    ) {
      candidates.push({ node: rawNode, backendNodeId: rawNode.backendDOMNodeId })
    }
  }
  return candidates
}

function indexNodes(nodes: readonly unknown[]): Map<string, Record<string, unknown>> {
  const nodeById = new Map<string, Record<string, unknown>>()
  for (const rawNode of nodes) {
    if (isPlainRecord(rawNode) && typeof rawNode.nodeId === 'string') {
      nodeById.set(rawNode.nodeId, rawNode)
    }
  }
  return nodeById
}

/** Asks the page about each node, a few at a time, and adds the password inputs to `confirmed`. */
function probePasswordInputs(
  backendNodeIds: readonly number[],
  describeNode: (backendNodeId: number) => Promise<unknown>,
  confirmed: Set<number>,
  options: { isCancelled?: () => boolean } | undefined
): Promise<void[]> {
  let cursor = 0
  const workerCount = Math.min(MAX_DESCRIBE_CONCURRENCY, backendNodeIds.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < backendNodeIds.length) {
      if (options?.isCancelled?.()) {
        return
      }
      const backendNodeId = backendNodeIds[cursor]
      cursor += 1
      try {
        const described = await describeNode(backendNodeId)
        if (isPasswordInputDescribeNodeResult(described)) {
          confirmed.add(backendNodeId)
        }
      } catch (error) {
        if (error instanceof BrowserError) {
          throw error
        }
        // Fail closed when a candidate node detaches mid-snapshot.
        confirmed.add(backendNodeId)
      }
    }
  })
  return Promise.all(workers)
}

/** The same node object when there is nothing to hide in it. */
function maskNode(
  node: Record<string, unknown>,
  passwordInputs: ReadonlySet<Record<string, unknown>>,
  descendantIds: ReadonlySet<string>
): Record<string, unknown> {
  if (passwordInputs.has(node)) {
    const nextValue = maskAxStringProp(node.value)
    return nextValue === node.value ? node : { ...node, value: nextValue }
  }
  if (typeof node.nodeId !== 'string' || !descendantIds.has(node.nodeId)) {
    return node
  }
  const nextName = maskAxNameProp(node.name)
  const nextValue = maskAxStringProp(node.value)
  if (nextName === node.name && nextValue === node.value) {
    return node
  }
  return {
    ...node,
    ...(nextName !== node.name ? { name: nextName } : {}),
    ...(nextValue !== node.value ? { value: nextValue } : {})
  }
}

export async function maskPasswordAxTreeResult(
  result: unknown,
  describeNode: (backendNodeId: number) => Promise<unknown>,
  options?: { isCancelled?: () => boolean }
): Promise<unknown> {
  if (
    options?.isCancelled?.() ||
    !isPlainRecord(result) ||
    !Array.isArray(result.nodes) ||
    result.nodes.length === 0
  ) {
    return result
  }

  const candidateNodes = nodesShowingBullets(result.nodes)
  if (candidateNodes.length === 0) {
    return result
  }

  const nodeById = indexNodes(result.nodes)
  const checkSubtreeNeedsMask = createSubtreeNeedsMaskChecker(nodeById)
  const candidatesNeedingMask: MaskCandidate[] = []
  const uniqueBackendIds: number[] = []
  const seenBackendIds = new Set<number>()

  for (const candidate of candidateNodes) {
    if (!checkSubtreeNeedsMask(candidate.node)) {
      continue
    }
    candidatesNeedingMask.push(candidate)
    if (!seenBackendIds.has(candidate.backendNodeId)) {
      seenBackendIds.add(candidate.backendNodeId)
      uniqueBackendIds.push(candidate.backendNodeId)
    }
  }

  if (candidatesNeedingMask.length === 0) {
    return result
  }

  const confirmedPasswordBackendIds = new Set<number>()
  const idsToDescribe = uniqueBackendIds.slice(0, MAX_PASSWORD_CANDIDATES)
  for (let i = MAX_PASSWORD_CANDIDATES; i < uniqueBackendIds.length; i += 1) {
    // Fail closed past the probe cap so adversarial pages cannot flood the debugger IPC queue.
    confirmedPasswordBackendIds.add(uniqueBackendIds[i])
  }

  await probePasswordInputs(idsToDescribe, describeNode, confirmedPasswordBackendIds, options)

  if (options?.isCancelled?.() || confirmedPasswordBackendIds.size === 0) {
    return result
  }

  const maskedRootNodes = new Set<Record<string, unknown>>()
  const maskedDescendantIds = new Set<string>()
  for (const candidate of candidatesNeedingMask) {
    if (!confirmedPasswordBackendIds.has(candidate.backendNodeId)) {
      continue
    }
    maskedRootNodes.add(candidate.node)
    markDescendants(candidate.node, nodeById, maskedDescendantIds)
  }

  const nextNodes = result.nodes.map((rawNode) =>
    isPlainRecord(rawNode) ? maskNode(rawNode, maskedRootNodes, maskedDescendantIds) : rawNode
  )

  return { ...result, nodes: nextNodes }
}
