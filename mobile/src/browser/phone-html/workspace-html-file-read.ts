import * as z from 'zod'
import { loadMobileFilePreview } from '../../files/preview/mobile-file-preview-request'
import { mobileTaskFilePath } from '../../files/session-documents/mobile-task-file-path'
import { askableRead } from '../../query/askable-reads'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { WorkspaceHtmlFile } from './workspace-html-page'

const fileStampRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'browser.phone-html-stat',
    method: 'files.stat',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'phone-html-stat',
      z.looseObject({ mtime: z.number(), size: z.number() })
    )
  })
)

type WorkspaceHtmlSource = {
  client: RpcClient
  worktreeId: string
  file: WorkspaceHtmlFile
  taskFolders: boolean
}

async function hostRelativePath({ client, worktreeId, file, taskFolders }: WorkspaceHtmlSource) {
  return taskFolders
    ? await mobileTaskFilePath(client, worktreeId, file.relativePath, file.absolutePath)
    : file.relativePath
}

/** Changes whenever the file is written, deleted or put back; rejects when the computer did not answer. */
export async function readWorkspaceHtmlStamp(source: WorkspaceHtmlSource): Promise<string> {
  const relativePath = await hostRelativePath(source)
  const stat = fileStampRead.interpret(
    await fileStampRead.request(source.client, {
      worktree: `id:${source.worktreeId}`,
      relativePath
    })
  )
  return stat.accepted ? `${stat.value.mtime}:${stat.value.size}` : 'unavailable'
}

/** Null when the phone cannot draw the whole file as the computer's browser would read it. */
export async function readWorkspaceHtml(
  source: WorkspaceHtmlSource,
  isCurrent: () => boolean
): Promise<string | null> {
  const relativePath = await hostRelativePath(source)
  const preview = await askableRead(() =>
    loadMobileFilePreview(source.client, source.worktreeId, relativePath, { isCurrent })
  )
  const readable = preview.status === 'ready' && preview.kind === 'html' && !preview.truncated
  // The computer decodes files as UTF-8; its browser can still show another charset.
  return readable && !preview.content.includes('\uFFFD') ? preview.content : null
}
