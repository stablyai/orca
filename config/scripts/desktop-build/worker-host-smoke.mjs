import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Main sends one of these for each repository when it lists worktrees. */
const RECORDED_CATALOG_LISTING = {
  type: 'listing:buildDetectedGit',
  reqId: 1,
  repo: { id: 'repo', path: '/repo/app', displayName: 'app', addedAt: 1 },
  settings: { workspaceDir: '/work', nestWorkspaces: true, workspaceDirHistory: [] },
  gitWorktrees: ['/repo/app', '/work/app/one', '/elsewhere/two'].map((path, index) => ({
    path,
    head: 'a'.repeat(40),
    branch: `refs/heads/branch-${index}`,
    isBare: false,
    isMainWorktree: index === 0
  })),
  metaFlagsById: {},
  importedPaths: { kind: 'empty', cacheKey: 'repo' }
}

/** What opening and paging through a chat asks its reader. */
const RECORDED_CHAT_READS = [
  { kind: 'database', operation: { kind: 'records' } },
  { kind: 'database', operation: { kind: 'sessions', after: null } },
  ...['chat-0', 'chat-1'].flatMap((sessionId) => [
    { kind: 'import-state', sessionId },
    {
      kind: 'domain-history',
      request: { sessionId, direction: 'hydrate', limit: 50, scope: 'every-agent' }
    },
    {
      kind: 'domain-history',
      request: {
        sessionId,
        direction: 'before',
        cursor: { epoch: 'epoch-1', sequence: 60 },
        limit: 50
      }
    },
    { kind: 'point', request: { sessionId, operation: { kind: 'latest-task-list' } } }
  ])
]

function seedChatJournal({ bunExecutable, root, databasePath }) {
  const seeded = spawnSync(
    bunExecutable,
    [
      '--conditions=orca-source',
      join(root, 'config/scripts/desktop-build/seed-chat-journal.ts'),
      databasePath
    ],
    { cwd: root, encoding: 'utf8', timeout: 60_000 }
  )
  if (seeded.error || seeded.status !== 0) {
    throw new Error(`Could not seed the chat journal: ${seeded.error?.message ?? seeded.stderr}`)
  }
}

export async function smokeWorkerHost({
  buildBinPath,
  bunExecutable,
  root,
  isolatedCwd,
  recordOrder,
  orderEnv,
  probeTimeoutMs,
  waitForChildExit
}) {
  const smokeJournalDb = join(isolatedCwd, 'smoke-journal.db')
  if (recordOrder) {
    seedChatJournal({ bunExecutable, root, databasePath: smokeJournalDb })
  } else {
    const smokeDb = new DatabaseSync(smokeJournalDb)
    try {
      smokeDb.exec('PRAGMA journal_mode = WAL')
    } finally {
      smokeDb.close()
    }
  }
  const chatReads = recordOrder ? [...RECORDED_CHAT_READS] : []
  await new Promise((resolveUtility, rejectUtility) => {
    const child = spawn(buildBinPath, ['--orca-internal-child', 'utility-worker-host-entry'], {
      cwd: isolatedCwd,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, ...orderEnv }
    })
    let stderr = ''
    let settled = false
    const settle = (signal, error) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      void waitForChildExit(child, signal).then(() => {
        if (error) {
          rejectUtility(error)
        } else {
          resolveUtility()
        }
      })
    }
    const timer = setTimeout(() => {
      settle('SIGKILL', new Error(`utility-worker-host-entry smoke timed out. stderr=${stderr}`))
    }, probeTimeoutMs)
    child.once('error', (error) => {
      settle('SIGKILL', new Error(`utility-worker-host-entry spawn error: ${error.message}`))
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    const loadedPorts = new Set()
    let catalogPending = recordOrder
    let chatPending = true
    const settleWhenDone = () => {
      if (!catalogPending && !chatPending) {
        settle('SIGTERM')
      }
    }
    const sendChatRead = () => {
      const operation = chatReads.shift()
      if (!operation) {
        chatPending = false
        settleWhenDone()
        return
      }
      child.send({
        __orcaBackendIpc: 'port-msg',
        portId: 2,
        data: { type: 'post', message: { id: chatReads.length, operation } }
      })
    }
    let lastWorkerMessage = ''
    child.on('message', (raw) => {
      if (settled || !raw || typeof raw !== 'object') {
        return
      }
      if (raw.__orcaBackendIpc === 'child' && raw.data?.type === 'ready') {
        child.send({
          __orcaBackendIpc: 'parent',
          portIds: [1],
          data: {
            type: 'spawn',
            id: 1,
            name: 'orca-worktree-catalog',
            filename: '/nonexistent/worktree-catalog-worker-entry.js'
          }
        })
        child.send({
          __orcaBackendIpc: 'parent',
          portIds: [2],
          data: {
            type: 'spawn',
            id: 2,
            name: 'orca-journal-sql-reader',
            filename: '/nonexistent/journal-sql-reader-entry.js',
            workerData: {
              filename: smokeJournalDb,
              originalFilename: smokeJournalDb
            }
          }
        })
      } else if (raw.__orcaBackendIpc === 'port-msg' && raw.data?.type === 'loaded') {
        loadedPorts.add(raw.portId)
        if (loadedPorts.has(1) && loadedPorts.has(2)) {
          if (recordOrder) {
            child.send({
              __orcaBackendIpc: 'port-msg',
              portId: 1,
              data: { type: 'post', message: RECORDED_CATALOG_LISTING }
            })
          }
          sendChatRead()
        }
      } else if (
        raw.__orcaBackendIpc === 'port-msg' &&
        raw.data?.type === 'json-message' &&
        typeof raw.data.json === 'string'
      ) {
        lastWorkerMessage = raw.data.json
        if (/"type":"(?:failed|listing:buildDetectedGitError)"/.test(raw.data.json)) {
          settle(
            'SIGKILL',
            new Error(
              `utility-worker-host-entry worker (portId=${raw.portId}) reported failure: ${raw.data.json} stderr=${stderr}`
            )
          )
        } else if (raw.data.json.includes('"type":"listing:buildDetectedGitResult"')) {
          catalogPending = false
          settleWhenDone()
        } else if (
          recordOrder &&
          raw.portId === 2 &&
          !raw.data.more &&
          !raw.data.json.includes('"type":"ready"')
        ) {
          sendChatRead()
        }
      } else if (
        raw.__orcaBackendIpc === 'port-msg' &&
        (raw.data?.type === 'error' || raw.data?.type === 'exit')
      ) {
        settle(
          'SIGKILL',
          new Error(
            `utility-worker-host-entry worker (portId=${raw.portId}) failed: ${JSON.stringify(raw.data)} lastMessage=${lastWorkerMessage} stderr=${stderr}`
          )
        )
      }
    })
    child.once('exit', (code) => {
      settle(
        'SIGKILL',
        new Error(`utility-worker-host-entry exited early (code=${code}). stderr=${stderr}`)
      )
    })
  })
}
