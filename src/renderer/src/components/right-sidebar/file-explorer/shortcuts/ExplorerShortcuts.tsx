import { useCurrentProject } from '@/components/persistant/use-current-project'
import { createContext, useContext, useMemo, useEffect, useSyncExternalStore } from 'react'
import { Check, Folder, Pin, PinOff } from 'lucide-react'
import { toast } from 'sonner'
import { ShortcutList } from './ShortcutList'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationExecutionHostId,
  useFileListOperationOwner
} from '../navigation/file-explorer-operation-owner'
import type { TreeNode, UseFileExplorerTreeResult } from '../tree/file-explorer-types'
import {
  readShortcuts,
  shortcutsKey,
  shortcutPath,
  toggleShortcut,
  type Shortcuts
} from './shortcuts'

import { collectionSources, projectCollections } from './project-collections'

const changed = 'orca-explorer-shortcuts'
function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh)
  window.addEventListener('storage', refresh)
  return () => {
    window.removeEventListener(changed, refresh)
    window.removeEventListener('storage', refresh)
  }
}

export function useExplorerShortcuts(workspace: string | null, root: string | null) {
  const owner = useFileListOperationOwner(workspace)
  const profile = useAppStoreKey('activeOrcaProfileId')
  const account = useAppStoreKey('orcaProfileAuthStatus', (auth) => auth?.cloud?.userId ?? null)
  const host = getFileExplorerOperationExecutionHostId(owner)
  const key = shortcutsKey(
    profile,
    account,
    host && JSON.stringify([host, owner.kind === 'runtime' ? owner.environmentId : null]),
    root ?? '',
    workspace
  )
  const t = useTranslate()
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return key ? localStorage.getItem(key) : null
      } catch {
        return null
      }
    },
    () => null
  )
  const state = useMemo(() => readShortcuts(raw, root ?? ''), [raw, root])
  if (!key || !workspace || !root) {
    return null
  }
  function save(next: Shortcuts) {
    if (!key) {
      return false
    }
    try {
      if (localStorage.getItem(key) !== raw) {
        throw new Error('Stale shortcuts')
      }
      localStorage.setItem(key, JSON.stringify(next))
      window.dispatchEvent(new Event(changed))
      return true
    } catch {
      toast.error(t('explorer.shortcuts.saveError', 'Could not save shortcuts. Try again.'))
      return false
    }
  }
  return { state, save, root, workspace, owner, key }
}

export const ShortcutContext = createContext<ReturnType<typeof useExplorerShortcuts>>(null)

export function ShortcutMenu({ node }: { node: TreeNode }) {
  const model = useContext(ShortcutContext)
  const t = useTranslate()
  if (
    !model ||
    node.outsideProject ||
    node.isSymlink ||
    JSON.stringify(node.operationOwner) !== JSON.stringify(model.owner) ||
    shortcutPath(model.root, node.relativePath) !== node.path
  ) {
    return null
  }
  const { state, save } = model
  const item = { path: node.relativePath, directory: node.isDirectory }
  const contains = (group: Shortcuts['groups'][number]) =>
    group.items.some((entry) => entry.path === item.path)
  const pinned = contains(state.groups[0])
  const toggle = (name: string) => save(toggleShortcut(state, name, item))
  return (
    <>
      <ContextMenuItem
        onSelect={() => {
          toggle('')
        }}
      >
        {pinned ? <PinOff /> : <Pin />}
        {pinned ? t('explorer.shortcuts.unpin', 'Unpin') : t('explorer.shortcuts.pin', 'Pin')}
      </ContextMenuItem>
      {state.groups.length > 1 && (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Folder />
            {t('explorer.shortcuts.collections', 'Collections')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-64 max-w-64 overflow-y-auto">
            {state.groups.slice(1).map((group) => (
              <ContextMenuItem
                key={group.name}
                onSelect={(event) => {
                  event.preventDefault()
                  toggle(group.name)
                }}
              >
                <Check className={contains(group) ? '' : 'invisible'} />
                <span className="truncate">{group.name}</span>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
    </>
  )
}

export function List({
  tree,
  visible,
  open
}: {
  tree: UseFileExplorerTreeResult
  visible: boolean
  open: (node: TreeNode) => void
}) {
  const model = useContext(ShortcutContext)
  const { statPath, loadDir, isDirStale, dirCache } = tree
  const rootCache =
    visible && tree.sourceWorkspaceId === model?.workspace && !tree.rootError
      ? tree.rootCache
      : undefined
  const rootPath = model?.root
  const host = model?.owner
  useEffect(() => {
    if (!rootPath || !host || !rootCache) {
      return
    }
    for (const node of collectionSources(rootPath, host, rootCache)) {
      void loadDir(node.path, 0, { force: isDirStale(node.path), wakeWslDistro: false })
    }
  }, [rootPath, host, rootCache, loadDir, isDirStale])
  const project = useCurrentProject(
    model?.workspace ?? null,
    getFileExplorerOperationExecutionHostId(host)
  )
  const automatic = useMemo(
    () => (rootPath && host ? projectCollections(rootPath, host, rootCache, dirCache) : []),
    [rootPath, host, rootCache, dirCache]
  )
  if (!model) {
    return null
  }
  const { owner, workspace, root } = model
  return (
    <ShortcutList
      key={model.key}
      project={project}
      automatic={automatic}
      state={model.state}
      save={model.save}
      activate={async (item, button) => {
        const path = shortcutPath(root, item.path)
        if (!path) {
          return false
        }
        const guard = captureFileExplorerOperationGuard(workspace, owner)
        const stat = await statPath(path)
        guard.assertCurrent()
        if (!button.isConnected || stat.escapesWorktree || stat.isDirectory !== item.directory) {
          return false
        }
        if (item.directory) {
          appStoreActions.revealInExplorer(workspace, path)
          if (document.activeElement === button) {
            button.closest<HTMLElement>('[data-orca-explorer-shell]')?.focus()
          }
        } else {
          open({
            name: basename(path),
            path,
            relativePath: item.path,
            isDirectory: false,
            depth: item.path.split('/').length - 1,
            operationOwner: owner
          })
        }
        return true
      }}
    />
  )
}
