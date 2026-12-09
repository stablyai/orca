// The per-launch MCP config files a terminal agent reads by path (`--mcp-config <file>`): owner-only
// (0600), named by their content, and kept for this run of Orca only, since any relay token in one
// ends with the run.
import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'
import { wslAutomountRootFor } from '../../wsl/filesystem/wsl-automount-root'
import { terminalMcpPanes } from './terminal-mcp-panes'

const DIR = 'mcp-terminal-launch'
const runStartedAt = Date.now()
/** Each folder's sweep of an earlier run's files, done once per run. */
const swept = new Map<string, Promise<void>>()

async function liveReferencedLaunchFiles(): Promise<Set<string>> {
  const panes = await terminalMcpPanes.all().catch(() => new Map())
  const liveIds = new Set(listRegisteredPtys().map((entry) => entry.ptyId))
  const referenced = new Set<string>()
  for (const [ptyId, pane] of panes) {
    if (pane.launchFile && (liveIds.size === 0 || liveIds.has(ptyId))) {
      referenced.add(pane.launchFile)
    }
  }
  return referenced
}

/** Where this host's per-launch files go, on this host. */
export function terminalMcpLaunchDir(): string {
  return join(getAppEnvironment().getPath('userData'), DIR)
}

async function launchDir(): Promise<string> {
  const dir = terminalMcpLaunchDir()
  // Made again each time: removing it while Orca runs mustn't stop later launches.
  await mkdir(dir, { recursive: true, mode: 0o700 })
  let sweep = swept.get(dir)
  if (!sweep) {
    // Only sweep .json files from earlier runs that no surviving recorded terminal still references.
    sweep = Promise.all([readdir(dir), liveReferencedLaunchFiles()]).then(
      async ([names, referenced]) => {
        // Config files only: a Pi extension holds no token, and a Pi that outlived the restart
        // reloads it from here.
        for (const name of names.filter((file) => file.endsWith('.json'))) {
          if (referenced.has(name)) {
            continue
          }
          const fullPath = join(dir, name)
          const info = await stat(fullPath).catch(() => null)
          if (info && info.mtimeMs >= runStartedAt) {
            continue
          }
          await rm(fullPath, { force: true })
        }
      }
    )
    swept.set(dir, sweep)
  }
  await sweep.catch(() => undefined)
  return dir
}

/** Writes `contents` for `agent`'s launch and answers its path on this host. */
export async function writeTerminalMcpLaunchFile(
  agent: string,
  contents: string,
  extension = 'json'
): Promise<string> {
  const digest = createHash('sha256').update(contents).digest('hex').slice(0, 24)
  const path = join(await launchDir(), `${agent}-${digest}.${extension}`)
  await writePluginFileAtomically(path, contents, { mode: 0o600 })
  return path
}

const DRIVE_PATH = /^([A-Za-z]):[/\\](.*)$/

/** A host path as `distro` reads it through its drive mount; null when it isn't on a drive. */
export function wslGuestDrivePath(distro: string | null, path: string): string | null {
  const match = DRIVE_PATH.exec(path)
  if (!match) {
    return null
  }
  const root = wslAutomountRootFor(distro ?? '')
  const base = root.endsWith('/') ? root : `${root}/`
  return `${base}${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`
}
