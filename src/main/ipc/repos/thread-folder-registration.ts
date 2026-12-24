import { randomUUID } from 'node:crypto'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  identifyThreadDirectory,
  threadSwitchPending
} from '../../runtime/agent-session/launch/thread-directory'
import { ownsUnsentThread } from '../../runtime/agent-session/records/thread-retirement'
import { threadWindowMatches } from '../../runtime/rpc/methods/structured-sessions/creation/thread-window-matches'
import { empty } from '../../runtime/rpc/methods/structured-sessions/creation/thread-answer'
import {
  localThreadPath,
  probeThreadFolder,
  threadFolderSnapshot,
  checkThreadFolderVersion
} from './thread-folder-catalog'
import type { addLocalRepoFromPath } from './local-repo-registration'

type Register = (
  path: string,
  kind: 'folder' | 'git',
  displayName: undefined,
  beforeRegister: () => Promise<() => void>
) => ReturnType<typeof addLocalRepoFromPath>
// 注册令牌只允许原窗口、原未发送会话及确认时的同一目录和项目类型使用一次。
export function threadFolderRegistration(
  store: Store,
  runtime: OrcaRuntimeService | undefined,
  register: Register
) {
  const confirmations = new Map<number, { token: string; identity: string; expires: number }>()
  return async (
    sender: number,
    { path, sessionId, confirmation }: { path: string; sessionId: string; confirmation?: string }
  ) => {
    const pending = confirmations.get(sender)
    confirmations.delete(sender)
    const host = getStructuredAgentSessionHost()
    const record = host?.deps.store.getRecord(sessionId)
    const owner = record?.threadOrigin
    if (
      !runtime ||
      !host ||
      !owner ||
      !owner.connectionId.startsWith(`desktop-renderer:${sender}:`) ||
      !localThreadPath(path)
    ) {
      throw new Error('thread_folder_unavailable')
    }
    const exclusive = await runtime.desktopDraftGuard?.()
    const check = () => {
      const current = host.deps.store.getRecord(sessionId)
      if (
        !exclusive?.() ||
        threadSwitchPending(sessionId) ||
        !ownsUnsentThread(current, host.getSessionTabId(sessionId), owner) ||
        current.threadOrigin.generation !== owner.generation ||
        !threadWindowMatches(runtime, current, true)
      ) {
        throw new Error('thread_folder_stale')
      }
    }
    const resolve = async () => {
      check()
      const dir = await identifyThreadDirectory(path)
      const groups = () =>
        runtime
          .getExistingOrchestrationDb()
          ?.listBotGroups(true)
          .map((group) => group.folderWorkspaceId) ?? []
      const match = await probeThreadFolder(store, dir.real, groups())
      if (!(await empty(host, sessionId))) {
        throw new Error('thread_has_input')
      }
      const current = await identifyThreadDirectory(path)
      if (JSON.stringify(current) !== JSON.stringify(dir)) {
        throw new Error('thread_folder_changed')
      }
      const verify = () => {
        check()
        checkThreadFolderVersion(match.generation, threadFolderSnapshot(store, groups()).generation)
      }
      return {
        verify,
        dir,
        realPath: dir.real,
        match,
        identity: JSON.stringify([sessionId, owner.generation, dir, match])
      }
    }
    const { realPath, match, identity, verify, dir } = await resolve()
    verify()
    if (
      confirmation &&
      (!pending ||
        pending.token !== confirmation ||
        pending.expires < Date.now() ||
        pending.identity !== identity)
    ) {
      throw new Error('thread_folder_changed')
    }
    if (match.workspaceId) {
      return { realPath, repoId: match.repoId, workspaceId: match.workspaceId }
    }
    if (!confirmation) {
      const token = randomUUID()
      confirmations.set(sender, { token, identity, expires: Date.now() + 300000 })
      return { realPath, confirmation: token }
    }
    const result = await register(realPath, match.kind, undefined, async () => {
      const latest = await resolve()
      checkThreadFolderVersion(identity, latest.identity)
      return latest.verify
    })
    if ('error' in result) {
      throw new Error(result.error)
    }
    const published = await resolve()
    published.verify()
    if (
      result.alreadyExisted ||
      published.match.repoId !== result.repo.id ||
      !published.match.workspaceId ||
      published.match.kind !== match.kind ||
      JSON.stringify(published.dir) !== JSON.stringify(dir)
    ) {
      throw new Error('thread_folder_changed')
    }
    return { realPath, repoId: result.repo.id, workspaceId: published.match.workspaceId }
  }
}
