import type { DirCache, FileExplorerOperationOwner, TreeNode } from '../tree/file-explorer-types'
import { shortcutPath, type Shortcuts, type Shortcut } from './shortcuts'

const sources = /^(projects|repos|notes|prototype|design|handover|docs)$/i
const sensitive =
  /secret|password|credential|token|private|\.env|\.pem|\.key|\.pfx|\.kdbx|id_rsa|id_ed25519|密钥|密码|凭据|私钥|邮箱/i

function alias(name: string) {
  if (/^(?:open[-_ ]?yards|oy)(?:[._ -]|$)/i.test(name)) {
    return 'OpenYards'
  }
  if (/^(?:persistant|orca-project-view)(?:[._ -]|$)/i.test(name)) {
    return 'Persistant'
  }
  if (/^yukie(?:[._ -]|$)/i.test(name)) {
    return 'Yukie'
  }
  return null
}

function safeNode(node: TreeNode, root: string, owner: FileExplorerOperationOwner, parent = '') {
  return (
    owner.kind !== 'unresolved' &&
    !node.isSymlink &&
    !node.outsideProject &&
    !node.name.startsWith('.') &&
    !sensitive.test(node.name) &&
    !/[/\\\p{Cf}]/u.test(node.name) &&
    node.relativePath === parent + node.name &&
    shortcutPath(root, node.relativePath) === node.path &&
    JSON.stringify(node.operationOwner) === JSON.stringify(owner)
  )
}

export function collectionSources(
  root: string,
  owner: FileExplorerOperationOwner,
  listing?: DirCache
) {
  if (!listing || listing.error || listing.outsideProject) {
    return []
  }
  return listing.children
    .slice(0, 512)
    .filter((node) => node.isDirectory && sources.test(node.name) && safeNode(node, root, owner))
    .slice(0, 7)
}

// Never infer project identity from arbitrary prose. Use named project roots and exact aliases only.
export function projectCollections(
  root: string,
  owner: FileExplorerOperationOwner,
  listing: DirCache | undefined,
  cache: Record<string, DirCache>
): Shortcuts['groups'] {
  if (!listing || listing.error || listing.outsideProject) {
    return []
  }
  const groups = new Map<string, Shortcut[]>()
  function include(name: string, node: TreeNode) {
    const items = groups.get(name) ?? []
    if (items.length < 64) {
      items.push({ path: node.relativePath, directory: node.isDirectory })
    }
    groups.set(name, items)
  }
  for (const node of listing.children.slice(0, 512)) {
    const name = alias(node.name)
    if (name && safeNode(node, root, owner)) {
      include(name, node)
    }
  }
  const dirs = collectionSources(root, owner, listing)
  const names = new Map<string, string>()
  for (const dir of dirs) {
    if (!/^(repos|projects)$/i.test(dir.name)) {
      continue
    }
    const sub = cache[dir.path]
    if (!sub || sub.error || sub.outsideProject) {
      continue
    }
    for (const node of sub.children.slice(0, 512)) {
      if (
        node.isDirectory &&
        node.name.length <= 64 &&
        safeNode(node, root, owner, `${dir.name}/`)
      ) {
        names.set(node.name.toLowerCase(), node.name)
      }
    }
  }
  for (const dir of dirs) {
    const sub = cache[dir.path]
    if (!sub || sub.error || sub.outsideProject) {
      continue
    }
    for (const node of sub.children.slice(0, 512)) {
      const name = alias(node.name) ?? names.get(node.name.toLowerCase())
      if (name && safeNode(node, root, owner, `${dir.name}/`)) {
        include(name, node)
      }
    }
  }
  return Array.from(groups, ([name, items]) => ({ name, items }))
    .sort((a, b) => Number(!alias(a.name)) - Number(!alias(b.name)) || a.name.localeCompare(b.name))
    .slice(0, 64)
}
