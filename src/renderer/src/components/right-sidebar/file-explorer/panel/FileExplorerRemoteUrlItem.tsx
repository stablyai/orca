import React, { useLayoutEffect, useRef, useState } from 'react'
import { Link, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { resolveRemoteFileUrlTarget } from '@/components/editor/monaco/remote-file-url-target'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeGitRemoteFileUrl } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { useAppStore } from '@/store/index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'

type Props = { node: TreeNode; worktreeId: string }

async function prepareLink(
  { node, worktreeId }: Props,
  signal: AbortSignal
): Promise<string | null> {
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
  const isCurrent = () => {
    if (signal.aborted) {
      return false
    }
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
  // The editor RPC requires a line. All supported hosts put it in the fragment.
  const lookup = () =>
    getRuntimeGitRemoteFileUrl(target.git, { relativePath: target.relativePath, line: 1 })
  const url = await lookup()
  if (!url || !isCurrent()) {
    return null
  }
  const link = new URL(url)
  if (link.protocol !== 'https:' || link.username || link.password) {
    return null
  }
  // Git reads the remote and its refspec separately. A config edit need not change HEAD.
  if ((await lookup()) !== url || !isCurrent()) {
    return null
  }
  link.hash = ''
  return link.href
}

export function FileExplorerRemoteUrlItem({
  node,
  worktreeId,
  closeMenu
}: Props & { closeMenu: () => void }): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  // The parent unmounts the item on dismissal, even during the menu's exit animation.
  useLayoutEffect(() => () => pending.current?.abort(), [])

  const copy = async (event: Event) => {
    // Keep the menu open until Git replies. Escape or choosing another command cancels the copy.
    event.preventDefault()
    if (pending.current) {
      return
    }
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    const { signal } = request
    const dismiss = () => {
      request.abort()
      closeMenu()
    }
    window.addEventListener('blur', dismiss, { signal })
    window.addEventListener('copy', dismiss, { signal, capture: true })
    window.addEventListener('cut', dismiss, { signal, capture: true })
    const href = await prepareLink({ node, worktreeId }, signal).catch(() => null)
    if (signal.aborted) {
      return
    }
    // End cancellation at dispatch. Report a failed write even after the menu unmounts.
    dismiss()
    const failureMessage = t(
      'auto.components.editor.richMarkdownLinkClipboard.copyLinkFailed',
      'Failed to copy link'
    )
    if (!href) {
      toast.error(failureMessage)
      return
    }
    await copyClipboardText({ text: href, failureMessage })
  }
  return (
    <ContextMenuItem disabled={busy} aria-busy={busy} onSelect={(event) => void copy(event)}>
      {busy ? <Loader2 className="animate-spin" /> : <Link />}
      {t('auto.components.editor.MonacoGutterContextMenu.7b57b1b468', 'Copy Remote URL')}
    </ContextMenuItem>
  )
}
