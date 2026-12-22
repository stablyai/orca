import React, { useEffect, useMemo, useState } from 'react'
import { EyeOff, FilePlus } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { joinPath } from '@/lib/path'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  IGNORE_FILE_ENTRIES,
  findIgnoreGitRoot,
  type IgnoreFileEntry
} from '../mutations/file-explorer-ignore-file'
import { useIgnoreFileGitRoots } from '../mutations/useFileAddToIgnore'

type FileExplorerAddToIgnoreSubmenuProps = {
  /** The right-clicked row; `.gitignore` is offered only inside a Git checkout. */
  nodePath: string
  onAddToIgnore: (entry: IgnoreFileEntry) => void
}

/** Probes the root ignore files once the submenu opens; a missing one is dimmed with a file-plus icon and gets created on use. */
function AddToIgnoreEntries({ nodePath, onAddToIgnore }: FileExplorerAddToIgnoreSubmenuProps) {
  const t = useTranslate()
  const worktree = useActiveWorktree()
  const worktreeId = worktree?.id ?? null
  const fileRoot = workspaceFileRoot(worktree)
  const { gitRoots } = useIgnoreFileGitRoots()
  const gitRoot = findIgnoreGitRoot(nodePath, gitRoots)?.root ?? null
  const entries = useMemo(
    () =>
      IGNORE_FILE_ENTRIES.flatMap((entry) => {
        const root = entry.gitCheckout ? gitRoot : fileRoot
        return root ? [{ entry, filePath: joinPath(root, entry.fileName) }] : []
      }),
    [gitRoot, fileRoot]
  )
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!worktreeId || !fileRoot) {
      return
    }
    let canceled = false
    // The submenu is local-only, so the local transport is the owner.
    const target: RuntimeClientTarget = { kind: 'local' }
    const context = { target, worktreeId, worktreePath: fileRoot }
    void Promise.all(
      entries.map(({ filePath }) => runtimePathExists(context, filePath).catch(() => true))
    ).then((exists) => {
      if (!canceled) {
        setMissing(new Set(entries.filter((_, i) => !exists[i]).map((e) => e.entry.fileName)))
      }
    })
    return () => {
      canceled = true
    }
  }, [worktreeId, fileRoot, entries])
  return (
    <>
      {entries.map(({ entry }) => (
        <ContextMenuItem
          key={entry.fileName}
          onSelect={() => onAddToIgnore(entry)}
          title={
            missing.has(entry.fileName)
              ? t('fileExplorer.addToIgnore.willCreate', 'Will be created at the repo root')
              : undefined
          }
        >
          <span className={missing.has(entry.fileName) ? 'text-muted-foreground' : undefined}>
            {entry.fileName}
          </span>
          {missing.has(entry.fileName) ? (
            <FilePlus className="ml-auto size-3.5 text-muted-foreground" aria-hidden />
          ) : null}
        </ContextMenuItem>
      ))}
    </>
  )
}

export function FileExplorerAddToIgnoreSubmenu({
  nodePath,
  onAddToIgnore
}: FileExplorerAddToIgnoreSubmenuProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <EyeOff className="size-3.5" />
        {t('fileExplorer.addToIgnore.label', 'Add to ignore')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        <AddToIgnoreEntries nodePath={nodePath} onAddToIgnore={onAddToIgnore} />
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
