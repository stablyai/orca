import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, parse } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isNativeLocalLocation } from '../../shared/execution-host/execution-host'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import { setTimeout as sleep } from 'node:timers/promises'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import {
  ncaProjectRequest,
  syncNcaDesktopProjects,
  type NcaConversation,
  type NcaProjectRequest
} from './nca-desktop-projects'

const policy = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    automatic: z.boolean(),
    seen: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
    indexed: z.array(z.string().regex(/^[a-f0-9]{64}$/)).default([])
  })
)
type Visibility = z.infer<typeof policy>
type LocalStore = Pick<AgentSessionRecordStore, 'getRecord' | 'listRecords' | 'onRecordsChanged'>
export const visibilityPath = (root: string) => join(root, 'nca-desktop-visibility.json')

export function ncaConversation(record: AgentSessionRecord): NcaConversation | undefined {
  if (!record.lastTurn || !isNativeLocalLocation(record.location)) {
    return
  }
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  if (handle?.agent !== 'nca' || handle.transport !== 'acp' || !handle.nativeId) {
    return
  }
  const home = record.launchedAccount?.accountHome ?? record.accountHome
  if (
    !isLegacyAgentSessionAccountHome(home) ||
    home.variable !== 'NCA_DATA_HOME' ||
    normalize(home.path) !== join(homedir(), '.nca')
  ) {
    return
  }
  const cwd =
    record.launchDirectory ??
    splitWorktreeIdForFilesystem(record.location.workspaceId)?.worktreePath
  if (
    !cwd ||
    !isAbsolute(cwd) ||
    cwd === homedir() ||
    cwd === parse(cwd).root ||
    normalize(cwd) !== cwd
  ) {
    return
  }
  return { cwd, nativeId: handle.nativeId }
}

// A user removing a sidebar entry must not find it re-created on the next prompt or app restart.
function key(cwd: string) {
  return createHash('sha256').update(cwd).digest('hex')
}

export async function loadNcaVisibility(root: string): Promise<Visibility> {
  try {
    return policy.parse(JSON.parse(await readFile(visibilityPath(root), 'utf8')))
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
      return { version: 1, automatic: false, seen: [], indexed: [] }
    }
    throw e
  }
}

async function saveNcaVisibility(
  root: string,
  automatic: boolean,
  seen: readonly string[],
  indexed: readonly string[]
) {
  const file = visibilityPath(root)
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(
      tmp,
      JSON.stringify({
        version: 1,
        automatic,
        seen: [...new Set(seen)],
        indexed: [...new Set(indexed)]
      }),
      {
        flag: 'wx',
        mode: 0o600
      }
    )
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => undefined)
  }
}

export async function updateNcaVisibility(
  root: string,
  conversations: readonly NcaConversation[],
  request: NcaProjectRequest,
  action: 'preview' | 'once' | 'enable' | 'automatic' | 'disable'
) {
  const conf = await loadNcaVisibility(root)
  if (action === 'disable') {
    await saveNcaVisibility(root, false, conf.seen, conf.indexed)
    return
  }
  if (action === 'automatic' && !conf.automatic) {
    return
  }
  const known = new Set(conf.seen)
  const indexed = new Set(conf.indexed)
  const fresh = conversations.filter((c) => !indexed.has(key(c.nativeId)) || !known.has(key(c.cwd)))
  // Re-list a new native thread even if its folder is already known. Never undo a manual removal.
  const result = await syncNcaDesktopProjects(
    fresh,
    request,
    action !== 'preview',
    (cwd) => !known.has(key(cwd))
  )
  if (action !== 'preview' && (action === 'enable' || result.checked.length)) {
    const current = await loadNcaVisibility(root)
    await saveNcaVisibility(
      root,
      action === 'enable' || current.automatic,
      [...current.seen, ...result.existing.map(key), ...result.added.map(key)],
      [...current.indexed, ...result.checked.map(key)]
    )
  }
  return result
}

/** Only the owning Mac handles its own durable sessions. Queue changes away from the chat commit. */
export function observeNcaDesktopProjects(
  {
    stateDirectory: root,
    createWorkspacePathResolver: resolvePaths
  }: {
    stateDirectory: string
    createWorkspacePathResolver?: () => (workspaceId: string) => Promise<string | null>
  },
  store: LocalStore
): () => void {
  if (process.platform !== 'darwin') {
    return () => {}
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  const pending = new Set<string>()
  const seen = new Set<string>()
  const request = ncaProjectRequest(controller.signal)
  function schedule() {
    if (timer || running || !pending.size || controller.signal.aborted) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      running = true
      void flush()
        .catch(() => {})
        .finally(() => {
          running = false
          schedule()
        })
    }, 1800)
    timer.unref()
  }
  async function flush() {
    const ids = Array.from(pending)
    pending.clear()
    const conf = await loadNcaVisibility(root)
    if (!conf.automatic || controller.signal.aborted) {
      return
    }
    const indexed = new Set(conf.indexed)
    const resolve = resolvePaths?.()
    const candidates = new Map<string, NcaConversation>()
    for (const id of ids) {
      const record = store.getRecord(id)
      if (
        !record?.lastTurn ||
        record.provider !== 'nca' ||
        !isNativeLocalLocation(record.location)
      ) {
        continue
      }
      let row = ncaConversation(record)
      if (!row && !record.launchDirectory && resolve) {
        const dir = await resolve(record.location.workspaceId).catch(() => null)
        if (dir) {
          row = ncaConversation({ ...record, launchDirectory: dir })
        }
      }
      if (row && !seen.has(row.nativeId) && !indexed.has(key(row.nativeId))) {
        candidates.set(id, row)
      }
    }
    // The first turn may commit before NCA has indexed its session.
    for (const delay of [0, 3500, 15000]) {
      if (!candidates.size || controller.signal.aborted) {
        return
      }
      if (delay) {
        await sleep(delay, undefined, { signal: controller.signal, ref: false })
      }
      for (const [id, c] of candidates) {
        const record = store.getRecord(id)
        if (
          !record ||
          agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId !==
            c.nativeId
        ) {
          candidates.delete(id)
        }
      }
      if (!candidates.size) {
        return
      }
      const done = await updateNcaVisibility(
        root,
        [...candidates.values()],
        request,
        'automatic'
      ).catch(() => null)
      if (done === undefined) {
        return
      }
      for (const id of done?.checked ?? []) {
        seen.add(id)
      }
      for (const [id, c] of candidates) {
        if (seen.has(c.nativeId)) {
          candidates.delete(id)
        }
      }
    }
  }
  function enqueue(ids: readonly string[]) {
    for (const id of ids) {
      const record = store.getRecord(id)
      if (record?.lastTurn && record.provider === 'nca') {
        pending.add(id)
      }
    }
    schedule()
  }
  const unbind = store.onRecordsChanged(enqueue)
  void loadNcaVisibility(root)
    .then((conf) => {
      if (!controller.signal.aborted && conf.automatic) {
        enqueue(store.listRecords().map((row) => row.sessionId))
      }
    })
    .catch(() => {})
  return () => {
    unbind()
    controller.abort()
    if (timer) {
      clearTimeout(timer)
    }
    pending.clear()
  }
}
