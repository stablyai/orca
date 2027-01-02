import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFileExplorerStatPath } from '../tree/use-file-explorer-stat-path'
import { ArrowUp, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { compareDirEntries } from '#shared/file-listing/file-name-sort'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { getRelativePathInsideRoot } from '@/lib/path'
import {
  getFileExplorerOperationOwner,
  requireMatchingFileExplorerOperationRoute
} from '@/lib/files/explorer/file-explorer-operation-owner'
import type { TreeNode, FileExplorerDirMore } from '@/lib/files/explorer/file-explorer-types'
import type { SourceControlScope } from '../../source-control/panel/worktree-scope'
import {
  fileExplorerEntriesToTreeNodes,
  readFileExplorerDirectory
} from '../tree/file-explorer-directory-listing'

type Props = { member: SourceControlScope; environmentId: string }
export function CompanionFiles({ member, environmentId }: Props) {
  const t = useTranslate()
  const [folders, setFolders] = useState<string[]>([])
  const [revision, refresh] = useState(0)
  const root = member.worktree.path
  const path = folders.at(-1) ?? root
  return (
    <>
      <div className="flex items-center gap-1 border-b border-border px-2 py-1">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('fileExplorer.member.up', 'Parent folder')}
          disabled={!folders.length}
          onClick={() => setFolders((f) => f.slice(0, -1))}
        >
          <ArrowUp />
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs" title={path}>
          {getRelativePathInsideRoot(path, root) || member.repo.displayName}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('fileExplorer.member.refresh', 'Refresh folder')}
          onClick={() => refresh((x) => x + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      <Directory
        key={JSON.stringify([path, revision])}
        path={path}
        member={member}
        environmentId={environmentId}
        enter={(dir) => setFolders((f) => [...f, dir])}
      />
    </>
  )
}

// Each directory owns its requests. Late pages cannot populate another checkout or folder.
function Directory({
  member,
  environmentId,
  path,
  enter
}: Props & { path: string; enter: (dir: string) => void }) {
  const t = useTranslate()
  const { worktreeId, worktree, executionHostId, placementWorkspaceId } = member
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [rows, setRows] = useState<TreeNode[]>([])
  const [cursor, setCursor] = useState<FileExplorerDirMore>()
  const [more, setMore] = useState<FileExplorerDirMore>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  useEffect(() => {
    let live = true
    async function load() {
      const owner = getFileExplorerOperationOwner(worktreeId)
      if (owner.kind !== 'runtime' || owner.environmentId !== environmentId || owner.readOnly) {
        throw new Error('Unresolved repository owner')
      }
      const page = await readFileExplorerDirectory(worktreeId, worktree.path, path, {
        after: cursor?.after
      })
      if (!live) {
        return
      }
      requireMatchingFileExplorerOperationRoute(worktreeId, owner)
      if (cursor && page.more && compareDirEntries(page.more.after, cursor.after) <= 0) {
        throw new Error('Directory listing did not advance')
      }
      const nodes = fileExplorerEntriesToTreeNodes(page.entries, path, -1, worktree.path, owner)
      setRows((previous) => (cursor ? previous.concat(nodes) : nodes))
      setMore(page.more)
    }
    void load()
      .catch(() => {
        if (live) {
          setError(true)
        }
      })
      .finally(() => {
        if (live) {
          setLoading(false)
        }
      })
    return () => {
      live = false
    }
  }, [worktreeId, worktree.path, path, cursor, environmentId])
  const statPath = useFileExplorerStatPath(worktreeId, worktree.path)
  const activation = useRef(0)
  useLayoutEffect(
    () => () => {
      activation.current++
    },
    []
  )
  async function open(node: TreeNode) {
    const request = ++activation.current
    try {
      if (node.isSymlink) {
        requireMatchingFileExplorerOperationRoute(worktreeId, node.operationOwner)
      }
      const target = node.isSymlink ? await statPath(node.path) : undefined
      if (activation.current !== request) {
        return
      }
      requireMatchingFileExplorerOperationRoute(worktreeId, node.operationOwner)
      if (target?.isDirectory ?? node.isDirectory) {
        enter(node.path)
        return
      }
      appStoreActions.openFile(
        {
          filePath: node.path,
          relativePath: target?.escapesWorktree ? node.path : node.relativePath,
          worktreeId,
          language: detectLanguage(node.path),
          mode: 'edit',
          runtimeEnvironmentId: environmentId
        },
        { executionHostId, placementWorkspaceId, preview: true }
      )
    } catch {
      if (activation.current !== request) {
        return
      }
      toast.error(
        t(
          'fileExplorer.member.openError',
          'Could not open this file. Refresh the folder and try again.'
        )
      )
    }
  }
  return (
    <div ref={setScroller} className="min-h-0 flex-1 overflow-auto py-1 scrollbar-sleek">
      <VirtualizedList
        rows={rows}
        scrollElement={scroller}
        fixedRowHeight
        estimateRowHeightPx={26}
        getRowKey={(node) => node.path}
        renderRow={(node) => (
          <Button
            key={node.path}
            variant="ghost-inset"
            size="sm"
            className="h-[26px] w-full justify-start"
            onClick={() => void open(node)}
          >
            {node.isDirectory ? (
              <FolderIcon open={false} className="size-4 shrink-0" />
            ) : (
              <FileTypeIcon filePath={node.path} className="size-4 shrink-0" />
            )}
            <span className="truncate">{node.name}</span>
          </Button>
        )}
      />
      {error ? (
        <p role="alert" className="p-3 text-xs">
          {t('fileExplorer.member.error', 'Could not load this folder. Refresh to try again.')}
        </p>
      ) : loading ? (
        <p role="status" className="p-3 text-xs text-muted-foreground">
          {t('fileExplorer.member.loading', 'Loading files…')}
        </p>
      ) : more ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setLoading(true)
            setCursor(more)
          }}
        >
          {t('fileExplorer.member.more', 'Load more')}
        </Button>
      ) : (
        !rows.length && (
          <p className="p-3 text-xs text-muted-foreground">
            {t('fileExplorer.member.empty', 'Empty folder')}
          </p>
        )
      )}
    </div>
  )
}
