import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { Store } from '../../persistence/loading-store/store'
import { createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { openTestAgentSessionRecordStoreSlot } from '../agent-session/records/agent-session-record-store-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import type { RpcRequest } from '../rpc/core'
import { RpcDispatcher } from '../rpc/dispatcher'
import { REPO_METHODS } from '../rpc/methods/projects/repo'

const noopLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {}
}

export async function setupRuntime(sandboxDir: string) {
  const dataFile = join(sandboxDir, 'profile', 'data.json')
  const journalDir = join(sandboxDir, 'profile')
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  const { store: recordStore, journalDatabase } = await openTestAgentSessionRecordStoreSlot({
    stateDirectory: journalDir,
    hostId: 'local',
    logger: noopLogger,
    legacySessionTabIds: [],
    teammateHomeBots: () => []
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: [...REPO_METHODS] })
  const call = (method: string, params: RpcRequest['params']) =>
    dispatcher.dispatch({ id: 'req-1', authToken: 'test', method, params })
  async function seedChat(index: number, workspaceId: string, launchDirectory: string) {
    const sessionId = `session-chat-${index}`
    const now = Date.UTC(2026, 0, 1)
    await recordStore.reserveOwner({
      sessionId,
      provider: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId,
        workspaceKind: 'git-worktree'
      },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(sandboxDir, 'claude-home') },
      spawnToken: `spawn-${index}`,
      claimKeyId: `key-${index}`,
      handoffOperationId: null,
      probe: { outcome: 'indeterminate', reason: 'no answer' },
      expectedFence: null,
      now,
      operation: {
        callerKey: 'test',
        operationId: `${now}-0000000000000000000000000000000${index}`,
        fingerprint: `fp-${index}`
      }
    })
    await recordStore.pinLaunchDirectory(sessionId, launchDirectory)
    await journalDatabase.openSession({
      sessionId,
      workspaceId,
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    })
  }
  return { runtime, dataFile, journalDir, store, recordStore, seedChat, call }
}

export async function initGitRepo(
  dir: string,
  message = 'init',
  remoteUrl?: string
): Promise<void> {
  await mkdir(dir, { recursive: true })
  await gitExecFileAsync(['init'], { cwd: dir })
  await gitExecFileAsync(['config', 'user.email', 'test@example.com'], { cwd: dir })
  await gitExecFileAsync(['config', 'user.name', 'Test User'], { cwd: dir })
  await writeFile(join(dir, 'README.md'), `${message}\n`)
  await gitExecFileAsync(['add', 'README.md'], { cwd: dir })
  await gitExecFileAsync(['commit', '-m', message], { cwd: dir })
  if (remoteUrl) {
    await gitExecFileAsync(['remote', 'add', 'origin', remoteUrl], { cwd: dir })
  }
}

export function seedPhysicalWorkspace(
  store: Store,
  source: string,
  worktreeId: string,
  metadataId: string
) {
  store.setWorktreeMeta(hostWorktreeTarget({ id: metadataId, hostId: 'local' }), {
    instanceId: 'main',
    displayName: 'Physical'
  })
  store.setWorkspaceSession(
    {
      ...store.getWorkspaceSession('local'),
      activeWorktreeId: worktreeId,
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: 'main-tab',
            worktreeId,
            title: 'zsh',
            ptyId: null,
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            startupCwd: join(source, 'src')
          }
        ]
      },
      openFilesByWorktree: {
        [worktreeId]: [
          {
            worktreeId,
            filePath: join(source, 'README.md'),
            relativePath: 'README.md',
            language: 'markdown'
          }
        ]
      }
    },
    'local'
  )
}

export function registerAlias(store: Store, path: string): void {
  store.addRepo({
    id: 'app',
    path,
    displayName: 'App',
    badgeColor: 'blue',
    addedAt: 1,
    kind: 'git'
  })
}
