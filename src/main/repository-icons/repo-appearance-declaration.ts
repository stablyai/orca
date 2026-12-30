import { realpath } from 'node:fs/promises'
import { extname, relative, sep } from 'node:path'
import type { RepoIcon } from '#shared/repository/appearance/repo-icon'
import { isRepoLucideIconName } from '#shared/repository/appearance/repo-lucide-icon-names'
import { MAX_ORCA_YAML_BYTES } from '#shared/workspace-setup/orca-yaml-file-limit'
import { parseOrcaYaml } from '#shared/workspace-setup/orca-yaml'
import { isDescendantOrEqualExact } from '../filesystem/local-file-io/filesystem-path-containment'
import { readLocalIconFile, readLocalImageIcon } from './repo-icon-file-detection'

async function containedFile(root: string, path: string): Promise<string | null> {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '')
  const parts = normalized.split('/')
  if (
    !normalized ||
    /^[a-zA-Z]:/.test(normalized) ||
    parts.some((part) => !part || part === '.' || part === '..' || part === '.git')
  ) {
    return null
  }
  try {
    const [realRoot, target] = await Promise.all([
      realpath(root),
      realpath(`${root}/${normalized}`)
    ])
    if (target === realRoot || !isDescendantOrEqualExact(target, realRoot)) {
      return null
    }
    return relative(realRoot, target).split(sep).join('/')
  } catch {
    return null
  }
}

async function declaredIcon(root: string, icon: string): Promise<RepoIcon | null> {
  if (icon.startsWith('lucide:')) {
    const name = icon.slice('lucide:'.length)
    return isRepoLucideIconName(name) ? { type: 'lucide', name } : null
  }
  if (!['.png', '.webp'].includes(extname(icon).toLowerCase())) {
    return null
  }
  const path = await containedFile(root, icon)
  if (!path) {
    return null
  }
  try {
    return await readLocalImageIcon(root, path)
  } catch {
    return null
  }
}

/** Read appearance defaults from the project root without following links outside it. */
export async function readDeclaredRepoAppearance(
  root: string
): Promise<{ repoIcon?: RepoIcon; badgeColor?: string }> {
  const path = await containedFile(root, 'orca.yaml')
  if (!path) {
    return {}
  }
  try {
    const bytes = await readLocalIconFile(root, path, MAX_ORCA_YAML_BYTES)
    const config = bytes ? parseOrcaYaml(bytes.toString('utf8')) : null
    const repoIcon = config?.icon ? await declaredIcon(root, config.icon) : null
    return {
      ...(repoIcon ? { repoIcon } : {}),
      ...(config?.badgeColor ? { badgeColor: config.badgeColor } : {})
    }
  } catch {
    return {}
  }
}
