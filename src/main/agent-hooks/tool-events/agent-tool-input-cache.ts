const MAX_PENDING_TOOL_INPUTS = 512
const MAX_PENDING_TOOL_INPUT_BYTES = 2 * 1024 * 1024
const MAX_SINGLE_TOOL_INPUT_BYTES = 256 * 1024
const PENDING_TOOL_INPUT_TTL_MS = 30 * 60_000

type PendingToolInput = { paneKey: string; input: unknown; bytes: number; recordedAt: number }

const pendingToolInputs = new Map<string, PendingToolInput>()
const pendingKeysByPane = new Map<string, Set<string>>()
let pendingToolInputBytes = 0

function pendingToolInputKey(paneKey: string, callId: string): string {
  return `${paneKey}\0${callId}`
}

function estimateBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '')
  } catch {
    return MAX_SINGLE_TOOL_INPUT_BYTES + 1
  }
}

function deletePendingToolInputKey(key: string): void {
  const entry = pendingToolInputs.get(key)
  if (!entry) {
    return
  }
  pendingToolInputs.delete(key)
  pendingToolInputBytes = Math.max(0, pendingToolInputBytes - entry.bytes)
  const keys = pendingKeysByPane.get(entry.paneKey)
  if (keys) {
    keys.delete(key)
    if (keys.size === 0) {
      pendingKeysByPane.delete(entry.paneKey)
    }
  }
}

function pruneExpiredPendingToolInputs(now: number): void {
  for (const [key, entry] of pendingToolInputs) {
    if (now - entry.recordedAt <= PENDING_TOOL_INPUT_TTL_MS) {
      break
    }
    deletePendingToolInputKey(key)
  }
}

function rememberPendingToolInputSize(key: string, input: unknown): number {
  return Buffer.byteLength(key) + estimateBytes(input)
}

export function rememberPendingToolInput(paneKey: string, callId: string, input: unknown): void {
  const key = pendingToolInputKey(paneKey, callId)
  const bytes = rememberPendingToolInputSize(key, input)
  if (bytes > MAX_SINGLE_TOOL_INPUT_BYTES) {
    return
  }
  const now = Date.now()
  pruneExpiredPendingToolInputs(now)
  deletePendingToolInputKey(key)
  while (
    pendingToolInputs.size >= MAX_PENDING_TOOL_INPUTS ||
    pendingToolInputBytes + bytes > MAX_PENDING_TOOL_INPUT_BYTES
  ) {
    const oldest = pendingToolInputs.keys().next().value
    if (oldest === undefined) {
      break
    }
    deletePendingToolInputKey(oldest)
  }
  pendingToolInputs.set(key, { paneKey, input, bytes, recordedAt: now })
  pendingToolInputBytes += bytes
  let keys = pendingKeysByPane.get(paneKey)
  if (!keys) {
    keys = new Set()
    pendingKeysByPane.set(paneKey, keys)
  }
  keys.add(key)
}

export function takePendingToolInput(paneKey: string, callId: string): unknown {
  const key = pendingToolInputKey(paneKey, callId)
  const entry = pendingToolInputs.get(key)
  if (!entry) {
    return undefined
  }
  deletePendingToolInputKey(key)
  return Date.now() - entry.recordedAt <= PENDING_TOOL_INPUT_TTL_MS ? entry.input : undefined
}

/** Drops cached Pi-family tool inputs when a pane closes, resets, or the hook server stops. */
export function clearAgentToolCallInputs(paneKey?: string): void {
  if (pendingToolInputs.size === 0) {
    return
  }
  if (paneKey === undefined) {
    pendingToolInputs.clear()
    pendingKeysByPane.clear()
    pendingToolInputBytes = 0
    return
  }
  const keys = pendingKeysByPane.get(paneKey)
  if (!keys) {
    return
  }
  for (const key of keys) {
    const entry = pendingToolInputs.get(key)
    if (entry) {
      pendingToolInputBytes = Math.max(0, pendingToolInputBytes - entry.bytes)
      pendingToolInputs.delete(key)
    }
  }
  pendingKeysByPane.delete(paneKey)
}

/** Keeps pending tool-input correlation attached when a pane's key is aliased to a new owner. */
export function moveAgentToolCallInputs(fromPaneKey: string, toPaneKey: string): void {
  if (fromPaneKey === toPaneKey || pendingToolInputs.size === 0) {
    return
  }
  const keys = pendingKeysByPane.get(fromPaneKey)
  if (!keys) {
    return
  }
  const now = Date.now()
  const prefix = `${fromPaneKey}\0`
  const moved: { callId: string; entry: PendingToolInput }[] = []
  for (const key of keys) {
    const entry = pendingToolInputs.get(key)
    if (entry) {
      pendingToolInputBytes = Math.max(0, pendingToolInputBytes - entry.bytes)
      pendingToolInputs.delete(key)
    }
    if (entry && key.startsWith(prefix) && now - entry.recordedAt <= PENDING_TOOL_INPUT_TTL_MS) {
      moved.push({ callId: key.slice(prefix.length), entry })
    }
  }
  pendingKeysByPane.delete(fromPaneKey)
  if (moved.length === 0) {
    return
  }
  let targetKeys = pendingKeysByPane.get(toPaneKey)
  if (!targetKeys) {
    targetKeys = new Set()
    pendingKeysByPane.set(toPaneKey, targetKeys)
  }
  for (const { callId, entry } of moved) {
    const nextKey = pendingToolInputKey(toPaneKey, callId)
    const nextBytes = Math.max(
      0,
      entry.bytes -
        Buffer.byteLength(pendingToolInputKey(fromPaneKey, callId)) +
        Buffer.byteLength(nextKey)
    )
    deletePendingToolInputKey(nextKey)
    pendingToolInputs.set(nextKey, {
      ...entry,
      paneKey: toPaneKey,
      bytes: nextBytes,
      recordedAt: now
    })
    pendingToolInputBytes += nextBytes
    targetKeys.add(nextKey)
  }
  pendingKeysByPane.set(toPaneKey, targetKeys)
}
