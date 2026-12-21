import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  type AgentSessionAttachmentUploadCommitResult
} from '../../../../../../shared/agent-session/agent-session-attachments'
import type { TerminalUploadRequest } from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-attachment-params'

function captureHost(environmentId: string) {
  return captureRuntimeTargetPairing({ kind: 'environment', environmentId })
}
type Host = ReturnType<typeof captureHost>
type Row = {
  key: number
  name: string
  size: number
  progress: number
  stored?: { id: string; path: string }
  error?: string
}
type Panel = { host: Host | null; open: boolean; rows: Row[] }
export const useTerminalUploads = create<Panel>(() => ({ host: null, open: false, rows: [] }))
const { getState, setState } = useTerminalUploads

function request<T>(host: Host, params: TerminalUploadRequest): Promise<T> {
  host.assertCurrent()
  return callRuntimeRpc<T>(host.target, 'terminal.temporaryUpload', params, {
    timeoutMs: 30000,
    expectedEnvironmentPairingRevision: host.revision
  })
}

export function openTerminalUploads(worktreeId: string, files: File[] = []): void {
  const app = useAppStore.getState()
  const id = getPairedWebClientEnvironmentId(app)
  if (!id || getKnownExecutionHostIdForWorktree(app, worktreeId) !== toRuntimeExecutionHostId(id)) {
    toast.error(translate('terminalUploads.host', 'Open a terminal on the paired server first.'))
    return
  }
  const current = getState().host
  if (!current?.isCurrent() || current.target.environmentId !== id) {
    setState({ host: captureHost(id), rows: [] })
  }
  setState({ open: true })
  enqueueFiles(files)
}

let tail = Promise.resolve()
let nextKey = 0
export function enqueueFiles(files: File[]): void {
  const { host } = getState()
  if (!host?.isCurrent()) {
    return
  }
  for (const file of files) {
    const row: Row = { key: ++nextKey, name: file.name, size: file.size, progress: 0 }
    setState((state) => ({ rows: [...state.rows, row] }))
    tail = tail.then(async () => {
      if (getState().host !== host) {
        return
      }
      let current = row
      function update(change: Partial<Row>): void {
        const next = { ...current, ...change }
        setState((state) => ({ rows: state.rows.map((item) => (item === current ? next : item)) }))
        current = next
      }
      if (file.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        update({ error: translate('terminalUploads.large', 'File exceeds 50 MB.') })
        return
      }
      let id: string | undefined
      try {
        const { uploadId } = await request<{ uploadId: string }>(host, {
          action: 'start',
          name: file.name,
          byteLength: file.size
        })
        id = uploadId
        let offset = 0
        do {
          const bytes = new Uint8Array(
            await file.slice(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES).arrayBuffer()
          )
          await request(host, {
            action: 'append',
            uploadId,
            offset,
            contentBase64: encodeBase64Bytes(bytes)
          })
          offset += bytes.length
          update({ progress: file.size ? Math.floor((99 * offset) / file.size) : 99 })
        } while (offset < file.size)
        const fileInfo = await request<AgentSessionAttachmentUploadCommitResult>(host, {
          action: 'commit',
          uploadId
        })
        update({
          stored: { id: uploadId, path: fileInfo.path },
          progress: 100,
          name: fileInfo.name
        })
      } catch (error) {
        update({ error: error instanceof Error ? error.message : String(error) })
        if (id && host.isCurrent()) {
          await request(host, { action: 'abort', uploadId: id }).catch(() => {})
        }
      }
    })
  }
}

export async function removeTerminalUpload(row: Row): Promise<void> {
  const { host } = getState()
  if (!host) {
    return
  }
  try {
    if (row.stored) {
      await request(host, { action: 'delete', uploadId: row.stored.id })
    }
    setState((state) => ({ rows: state.rows.filter((item) => item !== row) }))
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
  }
}
