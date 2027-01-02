import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../persistence/loading-store/store'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { resolveLocalFileRequestPath } from './local-file-access-resolution'

// No projects: nothing but the access kind decides what a read may reach.
const NO_PROJECTS: Store = Object.assign(Object.create(null), {
  getRepos: () => [],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getSettings: () => ({ nestWorkspaces: false, workspaceDir: '' })
})

const UPLOAD = '0f8b2c1e-7a34-4d52-9c61-3e5d7b9a1c20'
const DENIED = 'Access denied'

// Comment text names these paths and the app loads them unasked: anything but a stored file is a leak.
describe('chat-attachment access', () => {
  let root: string
  let folder: string
  let outside: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-chat-attachment-access-')))
    const store = path.join(root, 'agent-session-attachments')
    folder = path.join(store, UPLOAD)
    outside = path.join(root, 'private.mp4')
    mkdirSync(folder, { recursive: true })
    writeFileSync(path.join(folder, 'clip.mp4'), 'clip')
    writeFileSync(outside, 'private')
    installFakeAppEnvironment({ getPath: () => root })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(store, { hasSession: () => false })
    )
  })

  afterEach(() => {
    setAgentSessionAttachmentStore(null)
    rmSync(root, { recursive: true, force: true })
  })

  const read = (target: string, projects = NO_PROJECTS): Promise<string> =>
    resolveLocalFileRequestPath(target, { kind: 'chat-attachment' }, projects)

  it('reads a stored file', async () => {
    const clip = path.join(folder, 'clip.mp4')
    await expect(read(clip)).resolves.toBe(clip)
  })

  it('refuses a path that climbs out of the store', async () => {
    await expect(read(`${folder}/../../private.mp4`)).rejects.toThrow(DENIED)
  })

  it('refuses an absolute path outside the store, even one shaped like a stored file', async () => {
    const lookalike = path.join(root, 'other', 'agent-session-attachments', UPLOAD, 'clip.mp4')
    mkdirSync(path.dirname(lookalike), { recursive: true })
    writeFileSync(lookalike, 'private')
    await expect(read(outside)).rejects.toThrow(DENIED)
    await expect(read(lookalike)).rejects.toThrow(DENIED)
  })

  it('refuses a lookalike in a registered project but reads a store inside one', async () => {
    const lookalike = path.join(root, 'other', 'agent-session-attachments', UPLOAD, 'clip.mp4')
    mkdirSync(path.dirname(lookalike), { recursive: true })
    writeFileSync(lookalike, 'private')
    const projects: Store = Object.assign(Object.create(NO_PROJECTS), {
      getRepos: () => [
        { id: 'repo', path: root, displayName: 'repo', badgeColor: '#000', addedAt: 0 }
      ]
    })
    const clip = path.join(folder, 'clip.mp4')
    await expect(read(clip, projects)).resolves.toBe(clip)
    await expect(read(lookalike, projects)).rejects.toThrow(DENIED)
  })

  // Windows file symlinks need elevation, which test hosts usually lack.
  it.skipIf(process.platform === 'win32')('refuses a stored link that leads outside', async () => {
    const link = path.join(folder, 'link.mp4')
    symlinkSync(outside, link)
    await expect(read(link)).rejects.toThrow(DENIED)
  })
})
