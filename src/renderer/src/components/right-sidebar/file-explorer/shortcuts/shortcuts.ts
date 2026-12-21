import { getRelativePathInsideRoot, joinPath } from '@/lib/path'

export type Shortcut = { path: string; directory: boolean }
export type Shortcuts = {
  collapsed: boolean
  selected: string
  automatic?: string
  hidden?: string[]
  groups: { name: string; items: Shortcut[] }[]
}

export function shortcutsKey(
  profile: string | null,
  account: string | null,
  host: string | null,
  root: string,
  workspace: string | null
) {
  return profile && host && workspace && root
    ? `orca.explorer.shortcuts.v1:${JSON.stringify([profile, account, host, root, workspace])}`
    : null
}

export function shortcutPath(root: string, path: string): string | null {
  if (
    !root ||
    /[\\:\p{Cc}]/u.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..' || /[. ]$/.test(part))
  ) {
    return null
  }
  const absolute = joinPath(root, path)
  return getRelativePathInsideRoot(absolute, root) === path ? absolute : null
}

export function readShortcuts(raw: string | null, root: string): Shortcuts {
  const empty: Shortcuts = { collapsed: false, selected: '', groups: [{ name: '', items: [] }] }
  if (!raw) {
    return empty
  }
  try {
    const value = JSON.parse(raw)
    if (!Array.isArray(value?.groups)) {
      return empty
    }
    const groups: Shortcuts['groups'] = []
    const names = new Set<string>()
    for (const group of value.groups) {
      const name = group?.name
      if (
        typeof name !== 'string' ||
        name.trim() !== name ||
        name.length > 64 ||
        names.has(name) ||
        !Array.isArray(group.items)
      ) {
        continue
      }
      names.add(name)
      const paths = new Set<string>()
      const items: Shortcut[] = []
      for (const item of group.items) {
        if (
          typeof item?.path === 'string' &&
          typeof item.directory === 'boolean' &&
          !paths.has(item.path) &&
          shortcutPath(root, item.path)
        ) {
          paths.add(item.path)
          items.push({ path: item.path, directory: item.directory })
        }
      }
      if (name) {
        groups.push({ name, items })
      } else {
        groups.unshift({ name, items })
      }
    }
    if (!names.has('')) {
      groups.unshift(empty.groups[0])
    }
    return {
      groups,
      ...(typeof value.automatic === 'string' && value.automatic.length <= 64
        ? { automatic: value.automatic }
        : {}),
      ...(Array.isArray(value.hidden)
        ? {
            hidden: value.hidden.filter(
              (p: unknown) => typeof p === 'string' && shortcutPath(root, p)
            )
          }
        : {}),
      collapsed: value.collapsed === true,
      selected: names.has(value.selected) ? value.selected : ''
    }
  } catch {
    return empty
  }
}

export function toggleShortcut(state: Shortcuts, name: string, item: Shortcut): Shortcuts {
  return {
    ...state,
    groups: state.groups.map((group) => {
      if (group.name !== name) {
        return group
      }
      const remaining = group.items.filter((entry) => entry.path !== item.path)
      return {
        name,
        items: remaining.length === group.items.length ? [...remaining, item] : remaining
      }
    })
  }
}
