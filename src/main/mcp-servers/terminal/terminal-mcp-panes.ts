// What each agent terminal got from the host's MCP server list, by PTY, kept on disk so a terminal
// that outlives an Orca restart (its relay token died with the old run) still counts as out of date.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'
import type { TerminalMcpPaneLaunch } from './terminal-mcp-launch'

const FILE = 'mcp-terminal-panes.json'
const MAX_PANES = 500

const PaneSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string().max(64),
    workspaceKey: z.string().max(1024).nullable(),
    workspaceId: z.string().max(4096).nullable(),
    wsl: z.boolean(),
    wslDistro: z.string().max(256).nullable().optional(),
    fingerprint: z.string().max(128).nullable(),
    launchFile: z.string().max(256).optional(),
    skipped: z.array(z.string().max(64)).optional()
  })
)
const FileSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), panes: z.record(z.string(), PaneSchema) })
)

function livePtyIds(): Set<string> {
  return new Set(listRegisteredPtys().map((entry) => entry.ptyId))
}

/** Evict exited/unregistered PTYs before live ones so heavy spawn churn never drops a running terminal. */
function trimPanes(map: Map<string, TerminalMcpPaneLaunch>, max: number, keepPtyId?: string): void {
  if (map.size <= max) {
    return
  }
  const live = livePtyIds()
  for (const ptyId of map.keys()) {
    if (map.size <= max) {
      return
    }
    if (ptyId !== keepPtyId && !live.has(ptyId)) {
      map.delete(ptyId)
    }
  }
  for (const ptyId of map.keys()) {
    if (map.size <= max) {
      return
    }
    map.delete(ptyId)
  }
}

/** This run's records over the ones read from disk; written back in order, newest last. */
class TerminalMcpPanes {
  private readonly recorded = new Map<string, TerminalMcpPaneLaunch>()
  private readonly forgotten = new Set<string>()
  private loaded: Promise<Map<string, TerminalMcpPaneLaunch>> | null = null
  private writes: Promise<void> = Promise.resolve()
  /** A write is queued and hasn't read the records yet, so a newer record rides on it. */
  private writeQueued = false

  private path(): string {
    return join(getAppEnvironment().getPath('userData'), FILE)
  }

  private load(): Promise<Map<string, TerminalMcpPaneLaunch>> {
    this.loaded ??= readFile(this.path(), 'utf8').then(
      (text) => {
        const parsed = FileSchema.safeParse(JSON.parse(text))
        return new Map(parsed.success ? Object.entries(parsed.data.panes) : [])
      },
      // Missing or unreadable: no terminal of an earlier run is known to be out of date.
      () => new Map()
    )
    return this.loaded
  }

  private scheduleWrite(): void {
    if (this.writeQueued) {
      return
    }
    this.writeQueued = true
    this.writes = this.writes
      .then(async () => {
        this.writeQueued = false
        const panes = [...(await this.all())]
        await writePluginFileAtomically(
          this.path(),
          `${JSON.stringify({ version: 1, panes: Object.fromEntries(panes) })}\n`,
          { mode: 0o600 }
        )
      })
      .catch((error: unknown) => {
        console.warn('[mcp-servers] could not save which servers a terminal got', error)
      })
  }

  /** The newest `MAX_PANES`, preferring live PTYs over exited ones. */
  async all(): Promise<Map<string, TerminalMcpPaneLaunch>> {
    const base = await this.load().catch(() => new Map<string, TerminalMcpPaneLaunch>())
    if (this.forgotten.size > 0) {
      for (const ptyId of this.forgotten) {
        base.delete(ptyId)
      }
      this.forgotten.clear()
    }
    const merged = new Map(base)
    for (const [ptyId, pane] of this.recorded) {
      merged.delete(ptyId)
      merged.set(ptyId, pane)
    }
    trimPanes(merged, MAX_PANES)
    return merged
  }

  record(ptyId: string, pane: TerminalMcpPaneLaunch): void {
    this.forgotten.delete(ptyId)
    this.recorded.delete(ptyId)
    this.recorded.set(ptyId, pane)
    trimPanes(this.recorded, MAX_PANES, ptyId)
    this.scheduleWrite()
  }

  /** Drops exited/disconnected PTYs so they don't occupy slots or retain launch files. */
  forget(ptyIds: Iterable<string>): void {
    let changed = false
    for (const ptyId of ptyIds) {
      if (!this.forgotten.has(ptyId) || this.recorded.has(ptyId)) {
        this.forgotten.add(ptyId)
        this.recorded.delete(ptyId)
        changed = true
      }
    }
    if (changed) {
      this.scheduleWrite()
    }
  }
}

export const terminalMcpPanes = new TerminalMcpPanes()

/** At spawn commit: a fresh launch the host list decided for is recorded; a reattach keeps its own. */
export function recordTerminalMcpPaneForSpawn(args: {
  ptyId: string | undefined
  isReattach: boolean
  pane: TerminalMcpPaneLaunch | null | undefined
}): void {
  if (args.ptyId && !args.isReattach && args.pane) {
    terminalMcpPanes.record(args.ptyId, args.pane)
  }
}
