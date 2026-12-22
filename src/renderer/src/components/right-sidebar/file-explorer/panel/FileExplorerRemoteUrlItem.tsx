import React, { useEffect, useState } from 'react'
import { Link, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { resolveRemoteFileUrlTarget } from '@/components/editor/monaco/remote-file-url-target'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeGitRemoteFileUrl } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { useAppStore } from '@/store/index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'

type Props = { node: TreeNode; worktreeId: string }
type PreparedLink = { href: string; isCurrent: () => boolean }

async function prepareLink({ node, worktreeId }: Props): Promise<PreparedLink | null> {
  const guard = captureFileExplorerOperationGuard(worktreeId, node.operationOwner)
  const file = {
    worktreeId,
    filePath: node.path,
    relativePath: node.relativePath,
    runtimeEnvironmentId: runtimeTargetEnvironmentId(guard.route.target)
  }
  const resolve = () => {
    guard.assertCurrent()
    const state = useAppStore.getState()
    if (state.activeWorktreeId !== worktreeId) {
      return null
    }
    const target = resolveRemoteFileUrlTarget(
      state,
      file,
      file.relativePath,
      getSelectedFolderTwinHostId(state, worktreeId)
    )
    if (
      !target ||
      (target.git.target.kind === 'local' && target.git.connectionId) ||
      runtimeTargetEnvironmentId(target.git.target) !== file.runtimeEnvironmentId
    ) {
      return null
    }
    const tree = target.git.worktreeId
      ? findFirstIndexedWorktree(selectWorktreesByRepo(state), target.git.worktreeId)
      : undefined
    return { ...target, head: tree?.head, branch: tree?.branch }
  }
  const target = resolve()
  if (!target) {
    return null
  }
  // The editor RPC requires a line. All supported hosts put it in the fragment.
  const url = await getRuntimeGitRemoteFileUrl(target.git, {
    relativePath: target.relativePath,
    line: 1
  })
  if (!url) {
    return null
  }
  const link = new URL(url)
  if (link.protocol !== 'https:' || link.username || link.password) {
    return null
  }
  link.hash = ''
  return {
    href: link.href,
    isCurrent: () => {
      // A nested repo can take over this path while the same folder menu stays open.
      const current = resolve()
      return (
        current !== null &&
        current.git.worktreeId === target.git.worktreeId &&
        current.git.worktreePath === target.git.worktreePath &&
        current.git.connectionId === target.git.connectionId &&
        current.relativePath === target.relativePath &&
        current.head === target.head &&
        current.branch === target.branch
      )
    }
  }
}

export function FileExplorerRemoteUrlItem({ node, worktreeId }: Props): React.JSX.Element {
  const t = useTranslate()
  const [result, setResult] = useState<(Props & { link: PreparedLink | null }) | null>(null)
  // Radix mounts this child only inside an open menu. A Git reply can enable Copy, never write.
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      void prepareLink({ node, worktreeId })
        .catch(() => null)
        .then((link) => {
          if (active) {
            setResult({ node, worktreeId, link })
          }
        })
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [node, worktreeId])
  const ready = result?.node === node && result.worktreeId === worktreeId
  const copy = async () => {
    const failed = () =>
      toast.error(
        t('auto.components.editor.richMarkdownLinkClipboard.copyLinkFailed', 'Failed to copy link')
      )
    try {
      if (!ready || !result.link?.isCurrent()) {
        failed()
        return
      }
      await window.api.ui.writeClipboardText(result.link.href)
    } catch {
      failed()
    }
  }
  return (
    <ContextMenuItem disabled={!ready} aria-busy={!ready} onSelect={() => void copy()}>
      {ready ? <Link /> : <Loader2 className="animate-spin" />}
      {t('auto.components.editor.MonacoGutterContextMenu.7b57b1b468', 'Copy Remote URL')}
    </ContextMenuItem>
  )
}
