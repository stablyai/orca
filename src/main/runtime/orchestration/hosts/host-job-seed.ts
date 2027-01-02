import { errorMessage } from '#shared/errors/error-message'
import { posix } from 'node:path'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { linkedCheckout, linkHostRepo } from '../db/hosts/host-repo-store'
import { endJobSeed, jobSeed } from './host-job-seed-state'

// A clone of a large repo through the gateway may take long; the job waits for it.
const CLONE_TIMEOUT_MS = 30 * 60_000
const SHOW_TIMEOUT_MS = 10_000

function errorText(error: unknown): string {
  return errorMessage(error)
}

/** A URL without user or password: the pod gets only the address, its git goes through the gateway. */
function withoutCredentials(url: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    return url
  }
  try {
    const parsed = new URL(url)
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return url.replace(/\/\/[^/@]*@/, '//')
  }
}

/** The remote a coordinator checkout fetches from (origin, else its first), without credentials. */
async function checkoutRemoteUrl(checkout: string): Promise<string> {
  const { stdout } = await gitExecFileAsync(['remote'], { cwd: checkout, timeout: 10_000 })
  const remotes = stdout
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) {
    throw new Error(`${checkout} has no remote to clone from`)
  }
  const { stdout: url } = await gitExecFileAsync(['remote', 'get-url', remote], {
    cwd: checkout,
    timeout: 10_000
  })
  if (!url.trim()) {
    throw new Error(`${checkout}'s remote ${remote} has no URL`)
  }
  return withoutCredentials(url.trim())
}

async function hasPath(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'callOrchestrationWorkerServer'
      >
    }
  },
  environmentId: string,
  path: string
): Promise<boolean> {
  return runtime.parts.orchestration
    .callOrchestrationWorkerServer(
      environmentId,
      'worktree.show',
      { worktree: `path:${path}`, matchFolderWorkspaces: true },
      SHOW_TIMEOUT_MS
    )
    .then(
      () => true,
      () => false
    )
}

// One clone per pod and path at a time; jobs sharing it wait for the same one.
const cloning = new Map<string, Promise<void>>()

async function clonePoolRepo(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'getOrchestrationDb' | 'callOrchestrationWorkerServer'
      >
    }
  },
  jobId: string
): Promise<void> {
  const seed = jobSeed(jobId)
  if (!seed || (await hasPath(runtime, seed.environmentId, seed.path))) {
    return
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // The pod is the pool's: it takes the link a person set on a member of the pool.
  if (!linkedCheckout(db, seed.environmentId, seed.hostRepo)) {
    linkHostRepo(db, seed.environmentId, seed.hostRepo, seed.checkout)
  }
  const url = await checkoutRemoteUrl(seed.checkout)
  // The pod's own Orca clones (its git goes through the credential gateway) and adds the repo.
  await runtime.parts.orchestration.callOrchestrationWorkerServer(
    seed.environmentId,
    'repo.clone',
    { url, destination: posix.dirname(seed.path), folderName: posix.basename(seed.path) },
    CLONE_TIMEOUT_MS
  )
  if (!(await hasPath(runtime, seed.environmentId, seed.path))) {
    throw new Error(`the clone finished but ${seed.path} is not a workspace there`)
  }
}

/**
 * Clones a seeding job's repo into its worktree path on the pod it was placed on, before the job
 * starts. Null when there was nothing to clone or the clone is there; else why it failed.
 */
export async function seedJobWorktree(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'getOrchestrationDb' | 'callOrchestrationWorkerServer'
      >
    }
  },
  jobId: string
): Promise<string | null> {
  const seed = jobSeed(jobId)
  if (!seed) {
    return null
  }
  const key = `${seed.environmentId}\n${seed.path}`
  const running = cloning.get(key) ?? clonePoolRepo(runtime, jobId)
  cloning.set(key, running)
  try {
    await running
    return null
  } catch (error) {
    const why = errorText(error).replace(/\/\/[^/@\s]*@/g, '//')
    return `Could not clone ${seed.hostRepo} into ${seed.path} on the pod: ${why}`
  } finally {
    if (cloning.get(key) === running) {
      cloning.delete(key)
    }
    endJobSeed(jobId)
  }
}
