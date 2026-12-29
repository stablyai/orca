import { readdir, readFile, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

type Link = { id: string; cli: string; parent?: string }

function sessionRoots(): string[] {
  const home = homedir()
  const dirs =
    process.platform === 'win32'
      ? [
          join(
            process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'),
            'Claude-Data',
            'claude_pzs8sxrjxfjjc'
          ),
          join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude')
        ]
      : process.platform === 'darwin'
        ? [join(home, 'Library', 'Application Support', 'Claude')]
        : []
  return dirs.map((dir) => join(dir, 'claude-code-sessions'))
}

async function directories(root: string) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  return entries.filter((e) => e.isDirectory()).map((e) => join(root, e.name))
}

async function readLink(path: string): Promise<Link | null> {
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > 1024 * 1024) {
      return null
    }
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (
      data?.isArchived ||
      typeof data?.sessionId !== 'string' ||
      typeof data.cliSessionId !== 'string'
    ) {
      return null
    }
    const parent = data.spawnedFrom?.sessionId
    return {
      id: data.sessionId,
      cli: data.cliSessionId,
      parent: typeof parent === 'string' ? parent : undefined
    }
  } catch {
    // A running Desktop session may be rewriting this file.
    return null
  }
}

export async function desktopLinks(roots = sessionRoots()): Promise<Link[]> {
  const links: Link[] = []
  let remaining = 2048
  for (const root of roots) {
    for (const account of await directories(root)) {
      for (const folder of await directories(account)) {
        for (const name of await readdir(folder).catch(() => [])) {
          if (!/^local_[a-f0-9-]+\.json$/i.test(name)) {
            continue
          }
          if (--remaining < 0) {
            return []
          }
          const link = await readLink(join(folder, name))
          if (link) {
            links.push(link)
          }
        }
      }
    }
  }
  return links
}

function uniqueIndex(entries: [string, string][]) {
  const index = new Map<string, string | null>()
  for (const [id, value] of entries) {
    index.set(id, index.has(id) ? null : value)
  }
  return index
}

export function resolveDesktopParents(links: Link[], tabs: [string, string][]): [string, string][] {
  const byDesktop = uniqueIndex(links.map((l) => [l.id, l.cli]))
  const byCli = uniqueIndex(links.map((l) => [l.cli, l.id]))
  const byTab = uniqueIndex(tabs)
  function tab(id: string) {
    const cli = byDesktop.get(id)
    return cli && byCli.get(cli) === id ? byTab.get(cli) : null
  }
  const parents = new Map<string, string>()
  for (const link of links) {
    const child = tab(link.id)
    const parent = link.parent && tab(link.parent)
    if (child && parent) {
      parents.set(child, parent)
    }
  }
  const valid = new Map<string, boolean>()
  for (const child of parents.keys()) {
    const path = new Set<string>()
    let next: string | undefined = child
    while (next && !path.has(next) && !valid.has(next)) {
      path.add(next)
      next = parents.get(next)
    }
    const acyclic = next === undefined || valid.get(next) === true
    for (const node of path) {
      valid.set(node, acyclic)
    }
  }
  return [...parents].filter(([child]) => valid.get(child))
}
