import { createHash, randomBytes } from 'node:crypto'
import type { CredentialGatewayAgent } from './credential-gateway-routes'

export type CredentialGatewayGitScope = {
  read: readonly string[]
  push: string | null
  protectedBranches: readonly string[]
}

/** Never a worker's branch, whatever the repository: the branches people and releases use. */
const ALWAYS_PROTECTED =
  /^(main|master|trunk|develop|release(\/.*)?|releases\/.*|production|prod|stable)$/

export function isProtectedBranch(
  scope: CredentialGatewayGitScope | null,
  branch: string
): boolean {
  return ALWAYS_PROTECTED.test(branch) || (scope?.protectedBranches.includes(branch) ?? true)
}

/** What one launch's gateway token stands for; the host never sees the login behind it. */
export type CredentialGatewayLaunch = {
  /** The agent whose model routes it may use; a command job's token ('job') uses none. */
  agent: CredentialGatewayAgent | 'job'
  /** The coordinator's account the launch uses now; null is the CLI's own sign-in here. */
  accountId: string | null
  /** The paired host it was issued to; null for a launch on the coordinator itself. */
  environmentId: string | null
  dispatchId: string | null
  /** The Task it works for, known once its branch is bound: owns the branches it makes, across moves. */
  taskId: string | null
  /** The grant that carried it to its host; revoked with it. */
  grantId: string | null
  /** The pairing it was issued under: trust is checked against it on every use. */
  peerFingerprint: string | null
  /** The only branch its git pushes may update (refs/heads/<branch>); null pushes nothing. */
  branch: string | null
  /** Its repositories, chosen by the coordinator from its own checkout (never the host): what it
   *  may fetch (`forge/owner/repo`), the one it may push to, and branches it may never push. */
  git: CredentialGatewayGitScope | null
  /** Legacy persisted field, ignored by certificate-based authorization. */
  source: string | null
  /** The accounts a usage limit may move it to: any (an owner-tier host), or only these. */
  mayUseAccounts: 'any' | readonly string[]
  /** Started on the coordinator's selected account (`--account selected` or no --account): it moves
   *  when that selection changes. Absent on launches issued before this, which stay where they are. */
  followsSelected?: boolean
  /** Its last model call hit a usage limit, until then (epoch ms; null: no reset known). */
  limitedUntil?: number | null
  issuedAt: number
}

const TOKEN_PREFIX = 'ocg_'
// Tokens issued before the rename to credential gateway, accepted until they expire.
const LEGACY_TOKEN_PREFIX = 'orl_'

function pushRepoOf(launches: [string, CredentialGatewayLaunch][], grantId: string): string | null {
  return launches.find(([, launch]) => launch.grantId === grantId)?.[1].git?.push ?? null
}
/** No launch token outlives this, however long its worker runs; a restart gets a fresh grant. */
export const CREDENTIAL_GATEWAY_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60_000

/** Where launches outlive the process: by token hash, never the token itself. */
export type CredentialGatewayLaunchStore = {
  save: (hash: string, launch: CredentialGatewayLaunch) => void
  delete: (hash: string) => void
  load: () => [string, CredentialGatewayLaunch][]
}

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest()
}

/**
 * Per-launch tokens, kept only as hashes. A token dies when its Dispatch settles or its host is
 * unjoined, and moves to another account (a usage limit) without the agent noticing.
 */
export class CredentialGatewayLaunchTokens {
  private readonly launches: Map<string, CredentialGatewayLaunch>

  constructor(private readonly store?: CredentialGatewayLaunchStore) {
    this.launches = new Map(store?.load() ?? [])
  }

  private put(key: string, launch: CredentialGatewayLaunch): void {
    this.launches.set(key, launch)
    this.store?.save(key, launch)
  }

  private drop(key: string): boolean {
    this.store?.delete(key)
    return this.launches.delete(key)
  }

  /** Expired launches go when a new one is issued, not only when presented. */
  private sweep(now: number): void {
    for (const [key, launch] of this.launches) {
      if (now - launch.issuedAt > CREDENTIAL_GATEWAY_TOKEN_MAX_AGE_MS) {
        this.drop(key)
      }
    }
  }

  issue(
    launch: Omit<
      CredentialGatewayLaunch,
      'issuedAt' | 'source' | 'branch' | 'git' | 'taskId' | 'limitedUntil'
    > & {
      git?: CredentialGatewayGitScope | null
    },
    now: number = Date.now()
  ): string {
    this.sweep(now)
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    this.put(digest(token).toString('hex'), {
      ...launch,
      git: launch.git ?? null,
      taskId: null,
      source: null,
      branch: null,
      issuedAt: now
    })
    return token
  }

  /** The launch a presented token belongs to; null for anything else. Keyed by SHA-256, so the
   *  lookup reveals nothing about stored tokens. */
  resolve(token: string | null, now: number = Date.now()): CredentialGatewayLaunch | null {
    if (!token?.startsWith(TOKEN_PREFIX) && !token?.startsWith(LEGACY_TOKEN_PREFIX)) {
      return null
    }
    const key = digest(token).toString('hex')
    const launch = this.launches.get(key)
    if (!launch) {
      return null
    }
    if (now - launch.issuedAt > CREDENTIAL_GATEWAY_TOKEN_MAX_AGE_MS) {
      this.drop(key)
      return null
    }
    return launch
  }

  /** Drops the one token, e.g. when the grant carrying it could not be delivered. */
  revoke(token: string): boolean {
    return this.drop(digest(token).toString('hex'))
  }

  /** The worker's branch, known once its worktree exists; a moved worker keeps it. A protected or
   *  default branch is never bound, and a launch with no repository scope binds nothing. */
  bindBranch(
    grantId: string,
    branch: string,
    owner: { dispatchId: string; taskId: string } | null = null
  ): number {
    const launches = [...this.launches.entries()]
    // Another live worker's branch in the same repository is never handed to this one; the same
    // Task's earlier launch (before a move or an account switch) is not another worker.
    const heldElsewhere = launches.some(
      ([, other]) =>
        other.grantId !== grantId &&
        other.branch === branch &&
        (owner === null || other.taskId !== owner.taskId) &&
        other.git?.push === pushRepoOf(launches, grantId)
    )
    if (heldElsewhere) {
      return 0
    }
    let bound = 0
    for (const [key, launch] of launches) {
      // Bound once: a later report never moves a launch to another branch.
      const fresh = launch.branch === null || launch.branch === branch
      if (
        launch.grantId === grantId &&
        launch.git &&
        fresh &&
        !isProtectedBranch(launch.git, branch)
      ) {
        this.put(key, {
          ...launch,
          branch,
          dispatchId: launch.dispatchId ?? owner?.dispatchId ?? null,
          taskId: launch.taskId ?? owner?.taskId ?? null
        })
        bound += 1
      }
    }
    return bound
  }

  /** The repositories a live launch of this grant may use; null when it has none or is gone. */
  gitScopeOfGrant(grantId: string): CredentialGatewayGitScope | null {
    return [...this.launches.values()].find((launch) => launch.grantId === grantId)?.git ?? null
  }

  /** Whether any live launch still stands for this grant (its mirror namespace is kept). */
  hasGrant(grantId: string): boolean {
    return [...this.launches.values()].some((launch) => launch.grantId === grantId)
  }

  revokeGrant(grantId: string): number {
    return this.revokeWhere((launch) => launch.grantId === grantId)
  }

  /** Moves every launch of `dispatchId` on `fromAccountId` to `toAccountId`; how many moved. */
  rebindDispatch(
    dispatchId: string,
    fromAccountId: string | null,
    toAccountId: string | null
  ): number {
    let moved = 0
    for (const [key, launch] of this.launches) {
      if (launch.dispatchId === dispatchId && launch.accountId === fromAccountId) {
        this.put(key, { ...launch, accountId: toAccountId })
        moved += 1
      }
    }
    return moved
  }

  /** Moves the one launch behind `token` to another account, only while it still stands on the
   *  account and scope `seen` had: a newer selection or switch made meanwhile is kept. */
  rebindIfUnchanged(
    token: string,
    seen: Pick<CredentialGatewayLaunch, 'accountId' | 'mayUseAccounts'>,
    toAccountId: string | null
  ): boolean {
    const key = digest(token).toString('hex')
    const launch = this.launches.get(key)
    if (
      !launch ||
      launch.accountId !== seen.accountId ||
      JSON.stringify(launch.mayUseAccounts) !== JSON.stringify(seen.mayUseAccounts)
    ) {
      return false
    }
    this.put(key, { ...launch, accountId: toAccountId })
    return true
  }

  /**
   * The coordinator's selection for `agent` is now `accountId`: every launch that follows it moves
   * there at its next model call. One kept to its own account (not owner tier) keeps only the new one.
   */
  followSelection(agent: CredentialGatewayAgent, accountId: string | null): number {
    let moved = 0
    for (const [key, launch] of this.launches) {
      if (launch.followsSelected && launch.agent === agent && launch.accountId !== accountId) {
        const { limitedUntil: _limited, ...rest } = launch
        this.put(key, {
          ...rest,
          accountId,
          mayUseAccounts:
            launch.mayUseAccounts === 'any' ? 'any' : accountId === null ? [] : [accountId]
        })
        moved += 1
      }
    }
    return moved
  }

  /** A usage limit the launch's account answered with (or its end, with undefined); kept across restarts. */
  noteLimited(token: string, until: number | null | undefined): void {
    const key = digest(token).toString('hex')
    const launch = this.launches.get(key)
    if (!launch || launch.limitedUntil === until) {
      return
    }
    const { limitedUntil: _limited, ...rest } = launch
    this.put(key, until === undefined ? rest : { ...rest, limitedUntil: until })
  }

  /** The live launches of these grants, newest first. */
  launchesOfGrants(grantIds: readonly string[]): CredentialGatewayLaunch[] {
    const wanted = new Set(grantIds)
    return [...this.launches.values()]
      .filter((launch) => launch.grantId !== null && wanted.has(launch.grantId))
      .sort((a, b) => b.issuedAt - a.issuedAt)
  }

  revokeDispatch(dispatchId: string): number {
    return this.revokeWhere((launch) => launch.dispatchId === dispatchId)
  }

  revokeEnvironment(environmentId: string): number {
    return this.revokeWhere((launch) => launch.environmentId === environmentId)
  }

  private revokeWhere(match: (launch: CredentialGatewayLaunch) => boolean): number {
    let revoked = 0
    for (const [key, launch] of this.launches) {
      if (match(launch)) {
        this.drop(key)
        revoked += 1
      }
    }
    return revoked
  }
}

/** The credential gateway token a host's agent presents: Claude sends it as its auth token (Bearer or
 *  x-api-key), Codex as the provider's bearer key. */
export function presentedGatewayToken(
  headers: Readonly<Record<string, string | string[] | undefined>>
): string | null {
  const authorization = headers.authorization
  const bearer = typeof authorization === 'string' ? /^Bearer\s+(\S+)$/i.exec(authorization) : null
  if (bearer) {
    return bearer[1]
  }
  const apiKey = headers['x-api-key']
  return typeof apiKey === 'string' ? apiKey : null
}
