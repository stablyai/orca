import { lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { getDefaultWorkspaceDir } from '../../../../../shared/orca-profiles/constants'
import { join } from 'node:path'
import { AgentSessionAttachmentStore } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import type { TerminalUploadRequest } from '../../../../../shared/rpc-contract/structured-agent-session/agent-session-attachment-params'

const lifetime = 24 * 60 * 60 * 1000
const folderPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Keep this outside both the worktree and the chat store. Only the host chooses paths.
export class TerminalUploadStore {
  private readonly store: AgentSessionAttachmentStore
  private readonly expiry = new Map<string, NodeJS.Timeout>()
  private readonly owners = new Map<string, string>()
  constructor(private readonly root: string) {
    this.store = new AgentSessionAttachmentStore(root, { hasSession: () => false })
  }
  private async checkRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const info = await lstat(this.root)
    if (
      !info.isDirectory() ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    ) {
      throw new Error('Terminal upload directory is not private')
    }
  }
  // One deadline per file. Removing the last file leaves no polling timer.
  private expireAfter(id: string, delay: number): void {
    clearTimeout(this.expiry.get(id))
    const timer = setTimeout(
      () => {
        this.expiry.delete(id)
        void this.checkRoot()
          .then(() => this.remove(id))
          .catch(() => {
            // Leave locked files for the next sweep.
            this.owners.delete(id)
          })
      },
      Math.min(lifetime, Math.ceil(delay))
    )
    this.expiry.set(id, timer.unref())
  }
  private async remove(id: string): Promise<void> {
    const dir = join(this.root, id)
    if (!(await lstat(dir)).isDirectory()) {
      throw new Error('Invalid upload directory')
    }
    const files = await readdir(dir, { withFileTypes: true })
    if (files.length > 1 || files.some((f) => !f.isFile())) {
      throw new Error('Unexpected upload contents')
    }
    for (const file of files) {
      await rm(join(dir, file.name), { force: true })
    }
    await rmdir(dir)
    clearTimeout(this.expiry.get(id))
    this.expiry.delete(id)
    this.owners.delete(id)
  }
  async sweep(now = Date.now()): Promise<void> {
    await this.checkRoot()
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !folderPattern.test(entry.name) ||
        this.store.isUploadInFlight(entry.name)
      ) {
        continue
      }
      try {
        const stat = await lstat(join(this.root, entry.name))
        if (stat.mtimeMs <= now - lifetime) {
          await this.remove(entry.name)
        } else {
          this.expireAfter(entry.name, stat.mtimeMs + lifetime - now)
        }
      } catch {
        // A simultaneous delete or a locked file must not prevent the rest of the sweep.
      }
    }
  }
  async handle(callerKey: string, params: TerminalUploadRequest) {
    await this.checkRoot()
    if (params.action === 'start') {
      return this.store.stageUpload({ callerKey, name: params.name, byteLength: params.byteLength })
    }
    const { uploadId } = params
    const owner = { callerKey, uploadId }
    switch (params.action) {
      case 'append':
        return this.store.appendChunk({
          ...owner,
          offset: params.offset,
          contentBase64: params.contentBase64
        })
      case 'abort':
        return this.store.abortUpload(owner)
      case 'commit': {
        const file = await this.store.commitUpload(owner)
        this.owners.set(uploadId, callerKey)
        this.expireAfter(uploadId, lifetime)
        return file
      }
      case 'delete':
        if (this.owners.get(uploadId) !== callerKey) {
          throw new Error('Upload not found')
        }
        await this.remove(uploadId)
        return { deleted: true }
    }
  }
}

let uploads: TerminalUploadStore | undefined
export function handleTerminalUpload(callerKey: string, request: TerminalUploadRequest) {
  if (!uploads) {
    const service = new TerminalUploadStore(
      join(getDefaultWorkspaceDir(homedir()), '.orca-uploads')
    )
    uploads = service
    void service.sweep().catch(() => {
      /* The upload reports inaccessible storage. */
    })
  }
  return uploads.handle(callerKey, request)
}
