import type { TreeItem } from 'orca'
import type { FileRow } from './state'

export function knowledgeFileTree(files: FileRow[]): TreeItem[] {
  const root: TreeItem[] = []
  const folders = new Map<string, { key: string; label: string; children: TreeItem[] }>()
  for (const file of files) {
    const parts = file.path.split('/')
    const name = parts.pop() ?? file.path
    const label =
      file.title.trim().replace(/\s+/g, ' ') || name.replace(/\.md$/i, '').replace(/[-_]/g, ' ')
    let children = root
    let path = ''
    for (const part of parts) {
      path += `/${part}`
      let folder = folders.get(path)
      if (!folder) {
        folder = { key: `folder:${path}`, label: part, children: [] }
        folders.set(path, folder)
        children.push(folder)
      }
      children = folder.children
    }
    children.push({ key: file.id, label })
  }
  const sort = (items: readonly TreeItem[]): TreeItem[] =>
    [...items]
      .sort(
        (a, b) =>
          Number(Boolean(b.children)) - Number(Boolean(a.children)) ||
          a.label.localeCompare(b.label)
      )
      .map((item) => (item.children ? { ...item, children: sort(item.children) } : item))
  return sort(root)
}
