import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Link, RefreshCw } from 'lucide-react'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { getTerminalFileContext } from '@/components/terminal-pane/host-files/terminal-file-path-mapping'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { basename, dirname, getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import type { LinkedExplorerFolder } from '@/store/slices/editor/explorer/explorer-dir-state'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { FileExplorerTreeStatus } from '../tree/FileExplorerTreeStatus'

const ROW_HEIGHT = 26
// A deleted chat scratch folder stops its selector from resolving; a deleted subfolder is a plain ENOENT.
const MISSING_FOLDER = /ENOENT|selector_not_found/

/** The runtime lists a chat's scratch folder for its own host; the workspace file API refuses it. */
async function readLinkedFolder(folder: LinkedExplorerFolder): Promise<DirEntry[]> {
  const address = chatScratchFileAddress(folder.folderPath)
  if (!address) {
    throw new Error(folder.folderPath)
  }
  const { target } = getTerminalFileContext(
    folder.worktreeId,
    folder.worktreePath,
    folder.runtimeEnvironmentId
  )
  return callRuntimeRpc<Extract<RpcResultByMethod['files.readDir'], DirEntry[]>>(
    target,
    'files.readDir',
    { worktree: address.worktreeSelector, relativePath: address.relativePath },
    { timeoutMs: 15_000 }
  )
}

function HeaderButton({
  label,
  onClick,
  ref,
  children
}: {
  label: string
  onClick: () => void
  ref?: React.Ref<HTMLButtonElement>
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Read-only list of a linked folder that no workspace contains. */
export default function LinkedFolderList({
  folder,
  onExit
}: {
  folder: LinkedExplorerFolder
  onExit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const backRef = useRef<HTMLButtonElement>(null)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [listing, setListing] = useState<{
    folder: LinkedExplorerFolder
    entries: DirEntry[]
    failure: 'missing' | 'unreadable' | null
  } | null>(null)
  useEffect(() => {
    let current = true
    readLinkedFolder(folder).then(
      (entries) => current && setListing({ folder, entries, failure: null }),
      (error) =>
        current &&
        setListing({
          folder,
          entries: [],
          failure: MISSING_FOLDER.test(String(error)) ? 'missing' : 'unreadable'
        })
    )
    return () => {
      current = false
    }
  }, [folder])

  // Refresh keeps the current rows until the new read lands; another host's rows never stay.
  const loaded =
    listing?.folder.folderPath === folder.folderPath &&
    listing.folder.worktreeId === folder.worktreeId &&
    listing.folder.runtimeEnvironmentId === folder.runtimeEnvironmentId
      ? listing
      : null
  const atLinkedRoot = getRelativePathInsideRoot(folder.folderPath, folder.linkedRoot) === ''
  const entries = loaded?.entries ?? []

  const showFolder = (folderPath: string): void => {
    // Why: the clicked row unmounts, which would drop keyboard focus to the page.
    backRef.current?.focus({ preventScroll: true })
    appStoreActions.showLinkedFolderInExplorer({ ...folder, folderPath })
  }
  const openEntry = (entry: DirEntry): void => {
    const path = joinPath(folder.folderPath, entry.name)
    if (entry.isDirectory) {
      showFolder(path)
      return
    }
    openDetectedFilePath(path, null, null, {
      worktreeId: folder.worktreeId,
      worktreePath: folder.worktreePath,
      runtimeEnvironmentId: folder.runtimeEnvironmentId,
      hostFileOnly: true,
      onOpenFailure: (failure) => showFileLinkOpenFailureToast(path, failure)
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-7 min-h-7 items-center gap-1.5 px-2">
        <HeaderButton
          ref={backRef}
          label={
            atLinkedRoot
              ? t('browser.navigation.back', 'Back')
              : t('auto.components.sidebar.AddRepoSteps.cloneParentFolder', 'Parent folder')
          }
          onClick={() => (atLinkedRoot ? onExit() : showFolder(dirname(folder.folderPath)))}
        >
          <ArrowLeft className="size-3" />
        </HeaderButton>
        <span
          className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
          title={folder.folderPath}
        >
          {chatScratchFileAddress(folder.folderPath)?.relativePath
            ? basename(folder.folderPath)
            : t('bots.files.tab', 'Files')}
        </span>
        <HeaderButton
          label={t(
            'auto.components.right.sidebar.FileExplorerToolbar.d95e30fe28',
            'Refresh Explorer'
          )}
          onClick={() => appStoreActions.showLinkedFolderInExplorer(folder)}
        >
          <RefreshCw className="size-3" />
        </HeaderButton>
      </div>
      <ScrollArea
        className="min-h-0 flex-1"
        viewportRef={setScroller}
        scrollbarClassName="w-2"
        viewportClassName="h-full"
      >
        {entries.length === 0 ? (
          <FileExplorerTreeStatus
            isLoading={!loaded}
            error={null}
            isEmpty
            scopedToFolder
            emptyMessage={
              loaded?.failure === 'missing'
                ? t('auto.lib.folderWorkspacePathStatus.title.missing', 'Folder not found')
                : loaded?.failure === 'unreadable'
                  ? t('settings.appearance.warpThemes.couldNotReadFolder', 'Could not read folder.')
                  : undefined
            }
          />
        ) : (
          <div className="px-1.5 py-2">
            <VirtualizedList
              rows={entries}
              getRowKey={(entry) => entry.name}
              scrollElement={scroller}
              estimateRowHeightPx={ROW_HEIGHT}
              fixedRowHeight
              renderRow={(entry) => (
                <button
                  key={entry.name}
                  type="button"
                  title={entry.name}
                  className="flex h-[26px] w-full items-center gap-1 rounded-sm px-2 text-left text-xs transition-colors hover:bg-accent hover:text-foreground"
                  onClick={() => openEntry(entry)}
                >
                  {entry.isDirectory ? (
                    <FolderIcon
                      folderPath={entry.name}
                      open={false}
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  ) : entry.isSymlink ? (
                    <Link className="size-3 shrink-0 text-muted-foreground" />
                  ) : (
                    <FileTypeIcon
                      filePath={entry.name}
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="truncate">{entry.name}</span>
                </button>
              )}
            />
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
