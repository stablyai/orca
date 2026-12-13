import type { RepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import type {
  CatalogIconReply,
  DeferredCatalogIcons
} from '../../../../shared/repository/appearance/deferred-catalog-icons'
import { contentSnapshotId } from './content-snapshot-id'

type CatalogRow = { repoIcon?: RepoIcon | null }

// Each batch scans the current catalog. Avoid hashing the same upload for every batch.
const iconIds = new WeakMap<RepoIcon, { src: string; source: string; label?: string; id: string }>()

function inlineIconId(icon: RepoIcon): string | null {
  if (icon.type !== 'image' || !/^data:/i.test(icon.src)) {
    return null
  }
  const { src, source, label } = icon
  const cached = iconIds.get(icon)
  if (cached?.src === src && cached.source === source && cached.label === label) {
    return cached.id
  }
  const id = contentSnapshotId(JSON.stringify([src, source, label]))
  iconIds.set(icon, { src, source, label, id })
  return id
}

export function projectCatalogIcons<T extends CatalogRow>(
  rows: T[],
  defer?: boolean
): { rows: T[] } & DeferredCatalogIcons {
  if (!defer) {
    return { rows }
  }
  const deferredIcons: { index: number; id: string }[] = []
  const projected = rows.map((row, index) => {
    const id = row.repoIcon && inlineIconId(row.repoIcon)
    if (!id) {
      return row
    }
    deferredIcons.push({ index, id })
    return { ...row, repoIcon: undefined }
  })
  return deferredIcons.length ? { rows: projected, deferredIcons } : { rows }
}

export function readCatalogIcons(
  rows: readonly CatalogRow[],
  ids: readonly string[]
): CatalogIconReply {
  const pending = new Set(ids)
  const icons: CatalogIconReply['icons'] = {}
  for (const { repoIcon } of rows) {
    if (!repoIcon) {
      continue
    }
    const id = inlineIconId(repoIcon)
    if (id && pending.delete(id)) {
      icons[id] = repoIcon
      if (pending.size === 0) {
        break
      }
    }
  }
  return { icons }
}
