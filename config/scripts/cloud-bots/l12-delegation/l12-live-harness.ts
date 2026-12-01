// The L12 driver's live harness: a real desktop or paired orcad through the `orca` CLI, dev Sandbox
// Control's C1d GET as the delegating user, and the host's orchestration database read-only through
// sqlite3 (query-only). The token comes from an operator command and is never printed or stored.
// The operator's shell commands (token, host stop and start) are trusted input and run as given.
// Workers push to GitHub, so l12-live.ts pins the target first (l12-scratch-pin.ts).
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { DelegationAttemptResponse } from '../../../../src/shared/cloud-bots/bot-delegation-wire'
import type {
  L12Harness,
  L12LocalRows,
  L12ScAnswer,
  L12Scratch,
  L12StartInput,
  L12StartResult
} from './l12-driver'
import { L12_LOCAL_ROW_SQL } from './l12-local-rows'

const run = promisify(execFile)

export type L12LiveConfig = {
  host: 'desktop' | 'orcad'
  /** The `orca` CLI of the build under test. */
  orca: string
  /** The paired orcad's saved environment name (R2); absent for the desktop. */
  environment?: string
  /** The coordinator terminal handle the worker reports to. */
  from: string
  /** The host's clone of the scratch repository (its `--repo`), for scratch commits and ls-remote. */
  clone: string
  /** The host's orchestration.db, read with writes refused. */
  db: string
  scUrl: string
  /** Prints the delegating user's Sandbox Control bearer token on stdout. */
  scTokenCmd: string
  hostStopCmd: string
  hostStartCmd: string
  /** How long a host may take to stop or answer. */
  hostTimeoutMs: number
}

/** The local path a `--repo` selector resolves to on the host under test. */
export async function resolveL12RepoPath(
  config: Pick<L12LiveConfig, 'orca' | 'environment'>,
  selector: string
): Promise<string> {
  const target = config.environment ? ['--environment', config.environment] : []
  const { stdout } = await run(
    config.orca,
    ['repo', 'show', '--repo', selector, ...target, '--json'],
    {
      timeout: 60_000
    }
  )
  const path = (JSON.parse(stdout) as { result?: { repo?: { path?: unknown } } }).result?.repo?.path
  if (typeof path !== 'string') {
    throw new Error(`--repo ${selector} does not resolve to a local clone on this host.`)
  }
  return path
}

export function createLiveL12Harness(config: L12LiveConfig): L12Harness {
  const sh = (command: string) => run('/bin/sh', ['-c', command], { timeout: 120_000 })
  const git = async (...args: string[]) =>
    (await run('git', args, { cwd: config.clone, timeout: 60_000 })).stdout.trim()
  const orca = async (
    args: string[]
  ): Promise<{ ok: boolean; result?: unknown; error?: { code?: string; message?: string } }> => {
    const target = config.environment ? ['--environment', config.environment] : []
    const out = await run(config.orca, [...args, ...target, '--json'], { timeout: 120_000 }).then(
      (r) => r.stdout,
      (error: { stdout?: string }) => error.stdout ?? ''
    )
    try {
      return JSON.parse(out)
    } catch {
      return { ok: false, error: { code: 'unreadable', message: out.slice(0, 500) } }
    }
  }
  const answers = async () => (await orca(['status'])).ok === true
  const waitHost = async (up: boolean) => {
    const deadline = Date.now() + config.hostTimeoutMs
    while ((await answers()) !== up) {
      if (Date.now() >= deadline) {
        throw new Error(`The ${config.host} did not ${up ? 'answer' : 'stop'} in time.`)
      }
      await sleep(2_000)
    }
  }
  const sqlite = async (sql: string, ...args: string[]) => {
    // sqlite3 has no bound parameters from argv; values here are ids this driver read, quoted.
    const text = args.reduce((q, arg) => q.replace('?', `'${arg.replaceAll("'", "''")}'`), sql)
    // query_only, not -readonly: a read-only open can't make the WAL index of a closed database.
    const { stdout } = await run('sqlite3', [
      '-json',
      '-cmd',
      'PRAGMA query_only=ON',
      config.db,
      text
    ])
    const rows = stdout.trim() ? (JSON.parse(stdout) as Record<string, unknown>[]) : []
    return rows[0] ?? null
  }
  const scratch = async (prefix: string, tracked: boolean): Promise<L12Scratch> => {
    const name = `${prefix}-${Date.now().toString(36)}`
    const sha = await git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', `L12 ${name}`)
    await git('branch', name, sha)
    if (tracked) {
      await git('update-ref', `refs/remotes/origin/${name}`, sha)
    }
    return {
      baseBranch: name,
      cleanup: async () => {
        await git('branch', '-D', name)
        if (tracked) {
          await git('update-ref', '-d', `refs/remotes/origin/${name}`)
        }
      }
    }
  }

  return {
    host: config.host,
    now: Date.now,
    sleep,
    async start(input: L12StartInput): Promise<L12StartResult> {
      const answer = await orca([
        'orchestration',
        'worker-start',
        '--on',
        'cloud',
        '--from',
        config.from,
        '--repo',
        input.repo,
        '--spec',
        input.spec,
        ...(input.baseBranch ? ['--base-branch', input.baseBranch] : [])
      ])
      return answer.ok
        ? { ok: true, receipt: (answer.result ?? {}) as Record<string, unknown> }
        : { ok: false, code: answer.error?.code, message: answer.error?.message ?? 'failed' }
    },
    async scGet(attemptId: string): Promise<L12ScAnswer> {
      const token = (await sh(config.scTokenCmd)).stdout.trim()
      const response = await fetch(
        new URL(`/v1/bot-workers/attempts/${encodeURIComponent(attemptId)}`, config.scUrl),
        {
          headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
          redirect: 'manual'
        }
      )
      const body: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const code = (body as { error?: { code?: string } } | null)?.error?.code
        return { found: false, status: response.status, ...(code ? { code } : {}) }
      }
      return { found: true, attempt: DelegationAttemptResponse.parse(body).attempt }
    },
    async localRows(ids): Promise<L12LocalRows> {
      const task = await sqlite(L12_LOCAL_ROW_SQL.task, ids.taskId)
      return {
        delegation: await sqlite(L12_LOCAL_ROW_SQL.delegation, ids.dispatchId),
        dispatch: await sqlite(L12_LOCAL_ROW_SQL.dispatch, ids.dispatchId),
        task: task ? { id: String(task.id), status: String(task.status) } : null,
        workerDoneMails: Number(
          (await sqlite(L12_LOCAL_ROW_SQL.workerDoneMails, `dispatch:${ids.dispatchId}`))?.n ?? 0
        ),
        delegationCount: Number((await sqlite(L12_LOCAL_ROW_SQL.delegationCount))?.n ?? 0)
      }
    },
    async hostDown() {
      await sh(config.hostStopCmd)
      await waitHost(false)
    },
    async hostUp() {
      // The host keeps running after this command returns, so it is started detached.
      spawn('/bin/sh', ['-c', config.hostStartCmd], { detached: true, stdio: 'ignore' }).unref()
      await waitHost(true)
    },
    async remoteBranch(branch: string) {
      const line = await git('ls-remote', 'origin', `refs/heads/${branch}`)
      return line ? (line.split(/\s+/)[0] ?? null) : null
    },
    unpushedCommit: () => scratch('l12-unpushed', false),
    unreachableCommit: () => scratch('l12-unreachable', true)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
