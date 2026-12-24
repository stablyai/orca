import { homedir } from 'node:os'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, normalize, parse } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { runProcess } from '@orca/process-host'
import { NCA_MACOS_CLI } from '../../shared/agent-launch/catalog/nca'
import { ncaAppServerEnv } from './nca-app-server-env'

const project = lazyZodSchema(() =>
  z.looseObject({
    path: z.string().min(1),
    expanded: z.boolean(),
    pinned: z.boolean()
  })
)
const snapshot = lazyZodSchema(() =>
  z.object({
    revision: z.number().int().nonnegative().safe(),
    projects: z.array(project)
  })
)
const reply = lazyZodSchema(() =>
  z.object({
    id: z.number().int(),
    result: z.unknown().optional(),
    error: z.object({ code: z.number() }).optional()
  })
)
const threadList = lazyZodSchema(() =>
  z.object({
    threads: z.array(
      z.object({
        id: z.string(),
        cwd: z.string(),
        archived: z.boolean(),
        parent: z.unknown().optional()
      })
    )
  })
)
type Request = { method: string; params: Record<string, unknown> }
type Response = z.infer<typeof reply>
export type NcaConversation = { nativeId: string; cwd: string }
export type NcaProjectRequest = (requests: Request[]) => Promise<Response[]>

/** Use the installed host's public project API. Never edit the desktop catalog or session files. */
export function ncaProjectRequest(signal: AbortSignal): NcaProjectRequest {
  return async (requests) => {
    const env = ncaAppServerEnv()
    env.NCA_DATA_HOME = join(homedir(), '.nca')
    const input = `${[
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'orca', version: '1.0.0' } } },
      { method: 'initialized', params: {} },
      ...requests.map((request, i) => ({ ...request, id: i + 2 }))
    ]
      .map((row) => JSON.stringify(row))
      .join('\n')}\n`
    const result = await runProcess({
      program: NCA_MACOS_CLI,
      args: ['app-server', '--listen', 'stdio://'],
      env,
      cwd: homedir(),
      input,
      signal,
      timeoutMs: 15_000,
      maxOutputBytes: 2 * 1024 * 1024,
      killOnOutputLimit: true
    })
    if (
      signal.aborted ||
      result.code !== 0 ||
      result.signal ||
      result.timedOut ||
      result.outputTruncated
    ) {
      throw new Error(
        result.timedOut
          ? 'NCA desktop catalog timed out'
          : result.outputTruncated
            ? 'NCA desktop catalog too large'
            : 'NCA desktop catalog unavailable'
      )
    }
    const frames = new Map<number, Response>()
    for (const line of result.stdout.split('\n')) {
      if (!line.trim()) {
        continue
      }
      const data = reply.safeParse(JSON.parse(line))
      if (data.success) {
        if (frames.has(data.data.id)) {
          throw new Error('Duplicate NCA reply')
        }
        frames.set(data.data.id, data.data)
      }
    }
    return requests.map((_, i) => {
      const frame = frames.get(i + 2)
      if (!frame) {
        throw new Error('Incomplete NCA desktop response')
      }
      return frame
    })
  }
}

async function isFolder(path: string): Promise<boolean> {
  if (!isAbsolute(path) || normalize(path) === parse(path).root || path === homedir()) {
    return false
  }
  try {
    return (await stat(path)).isDirectory() && (await realpath(path)) === path
  } catch {
    return false
  }
}

function readSnapshot(response: Response | undefined) {
  const result = snapshot.safeParse(response?.result)
  if (!result.success || response?.error) {
    throw new Error('Invalid NCA desktop project list')
  }
  return result.data
}

/** Register existing directories only if the NCA host confirms the same native thread and cwd. */
export async function syncNcaDesktopProjects(
  candidates: readonly NcaConversation[],
  request: NcaProjectRequest,
  apply: boolean,
  mayAdd: (cwd: string) => boolean = () => true
): Promise<{
  added: string[]
  existing: string[]
  missing: string[]
  checked: string[]
  unverified: number
}> {
  const read = { method: 'nca/projects/read', params: {} }
  const grouped = new Map<string, Set<string>>()
  for (const { cwd, nativeId } of candidates) {
    const ids = grouped.get(cwd) ?? new Set<string>()
    ids.add(nativeId)
    grouped.set(cwd, ids)
  }
  const verified = new Set<string>()
  const checked: string[] = []
  let unverified = 0
  const dirs = [...grouped.keys()]
  for (let start = 0; start < dirs.length; start += 8) {
    const batch: string[] = []
    for (const cwd of dirs.slice(start, start + 8)) {
      if (await isFolder(cwd)) {
        batch.push(cwd)
      } else {
        unverified++
      }
    }
    if (!batch.length) {
      continue
    }
    const proofs = await request(
      batch.map((cwd) => ({
        method: 'nca/thread/list',
        params: { cwd, archived: false, limit: 20 }
      }))
    )
    for (const [i, cwd] of batch.entries()) {
      const info = threadList.safeParse(proofs[i]?.result)
      const ids = grouped.get(cwd)
      const matches =
        info.success && !proofs[i]?.error
          ? info.data.threads.filter(
              (t) => t.cwd === cwd && ids?.has(t.id) && !t.archived && !t.parent
            )
          : []
      if (!matches.length) {
        unverified++
        continue
      }
      checked.push(...matches.map((t) => t.id))
      if (mayAdd(cwd)) {
        verified.add(cwd)
      }
    }
  }
  if (!verified.size) {
    return { added: [], existing: [], missing: [], checked, unverified }
  }
  let current = readSnapshot((await request([read]))[0])
  const retained = new Set<string>()
  for (let retry = 0; retry < 3; retry++) {
    const registered = new Set(current.projects.map((p) => normalize(p.path)))
    for (const path of verified) {
      if (registered.has(path)) {
        retained.add(path)
      }
    }
    const existing = [...retained]
    const missing = [...verified].filter((path) => !registered.has(path))
    if (!apply || !missing.length) {
      return { added: [], existing, missing, checked, unverified }
    }
    for (const path of missing) {
      if (!(await isFolder(path))) {
        throw new Error('NCA project moved during registration')
      }
    }
    const projects = [
      ...current.projects,
      ...missing.map((path) => ({ path, pinned: false, expanded: false }))
    ]
    const [write] = await request([
      { method: 'nca/projects/update', params: { expectedRevision: current.revision, projects } }
    ])
    if (write?.error?.code === -32009) {
      // A concurrent UI edit wins. Preserve its order, removals and pin/expansion states.
      const now = readSnapshot((await request([read]))[0])
      for (const path of existing) {
        verified.delete(path)
      }
      current = now
      continue
    }
    const saved = readSnapshot(write)
    if (
      saved.revision <= current.revision ||
      !missing.every((path) => saved.projects.some((p) => p.path === path))
    ) {
      throw new Error('NCA did not confirm all desktop projects')
    }
    return { added: missing, existing, missing: [], checked, unverified }
  }
  throw new Error('NCA desktop projects changed while synchronizing')
}
