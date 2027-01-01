import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FileCode2, FileText, Folder, FolderOpen } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

type FileNode = { name: string; path: string; children?: Map<string, FileNode> }

function fileTree(paths: readonly string[]): Map<string, FileNode> {
  const root = new Map<string, FileNode>()
  for (const path of paths) {
    const parts = path.split('/')
    let level = root
    for (const [index, name] of parts.entries()) {
      if (index === parts.length - 1) {
        level.set(name, { name, path })
        break
      }
      let folder = level.get(name)
      if (!folder) {
        folder = { name, path: parts.slice(0, index + 1).join('/'), children: new Map() }
        level.set(name, folder)
      }
      if (!folder.children) {
        break
      }
      level = folder.children
    }
  }
  return root
}

type Selection = { selected: string; onSelect: (path: string) => void }

function FileRow({ node, selected, onSelect }: Selection & { node: FileNode }): React.JSX.Element {
  const [expanded, setExpanded] = useState(true)
  const active = node.path === selected
  const Icon = node.children
    ? expanded
      ? FolderOpen
      : Folder
    : node.name.endsWith('.md')
      ? FileText
      : FileCode2
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <li>
      <button
        type="button"
        title={node.path}
        aria-current={active ? 'true' : undefined}
        aria-expanded={node.children ? expanded : undefined}
        onClick={() => (node.children ? setExpanded(!expanded) : onSelect(node.path))}
        className={cn(
          'flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none',
          active && 'bg-accent font-medium text-accent-foreground'
        )}
      >
        {node.children ? <Chevron className="size-3 shrink-0 text-muted-foreground" /> : null}
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{node.name}</span>
      </button>
      {node.children && expanded ? (
        <ul className="ml-3 border-l border-border pl-2">
          {[...node.children.values()].map((child) => (
            <FileRow key={child.path} node={child} selected={selected} onSelect={onSelect} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

export function SkillFileTree({
  files,
  selected,
  onSelect
}: Selection & { files: string[] }): React.JSX.Element {
  const t = useTranslate()
  const nodes = useMemo(() => fileTree(files.slice(1)), [files])
  const entry = files[0]
  return (
    <nav
      aria-label={t('auto.components.skills.SkillDetailDialog.file', 'Preview file')}
      className="scrollbar-sleek min-h-0 max-h-[20dvh] overflow-auto md:max-h-none border-b border-border bg-muted/30 p-3 md:border-r md:border-b-0"
      onKeyDown={(event) => {
        if (
          !(event.target instanceof HTMLButtonElement) ||
          !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
        ) {
          return
        }
        const rows = Array.from(event.currentTarget.querySelectorAll('button'))
        const index = rows.indexOf(event.target)
        if (index === -1) {
          return
        }
        event.preventDefault()
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? rows.length - 1
              : index + (event.key === 'ArrowDown' ? 1 : -1)
        rows[next]?.focus()
      }}
    >
      <ul>
        <FileRow node={{ name: entry, path: entry }} selected={selected} onSelect={onSelect} />
      </ul>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">
        {t('auto.components.skills.SkillDetailDialog.attachments', 'Additional files')}
        <span className="tabular-nums">{files.length - 1}</span>
      </div>
      {nodes.size ? (
        <ul>
          {[...nodes.values()].map((node) => (
            <FileRow key={node.path} node={node} selected={selected} onSelect={onSelect} />
          ))}
        </ul>
      ) : (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {t('auto.components.skills.SkillDetailDialog.noFiles', 'No additional files')}
        </p>
      )}
    </nav>
  )
}
