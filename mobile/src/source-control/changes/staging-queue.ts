import type { QueryClient } from '@tanstack/react-query'
import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '../../../../src/shared/git/commands/git-write-rpc-timeout'
import { getRuntimePathBasename } from '../../../../src/shared/file-access/cross-platform-path'
import { sleep } from '../../../../src/shared/timers/sleep'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { readHostQueryLive } from '../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../../transport/rpc/rpc-refusal-message'
import {
  gitBulkStageRun,
  gitBulkUnstageRun,
  gitStageRun,
  gitUnstageRun
} from '../git/mobile-git-mutation-operations'
import { gitStatusQuery, type GitStatusRead } from './mobile-git-status-query'
import { withStagingMoves, type StagingMove, type StagingSide } from './staging-moves'

type StagingFailure = {
  to: StagingSide
  paths: ReadonlySet<string>
  /** Git's own words. */
  reason: string
}

type StagingState = {
  moves: readonly StagingMove[]
  failure: StagingFailure | null
}

// Long enough that a run of taps ends in one status read.
const READ_AFTER_MS = 400
const IDLE: StagingState = { moves: [], failure: null }

/**
 * Stages and unstages one workspace's files in the order they were tapped. The rows move at once,
 * Git's index takes one write at a time, and status is read once Git has them all. It outlives the
 * screen, so going back to another screen of the same page never drops a tap.
 */
export class StagingQueue {
  private state = IDLE
  private unsent: StagingMove[] = []
  private sending: Promise<void> | null = null
  private runs = 0
  private refusals = 0
  private client: RpcClient | null = null
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly queryClient: QueryClient,
    private readonly hostId: string,
    private readonly target: HostQueryTarget
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  readonly read = (): StagingState => this.state

  readonly clearFailure = (): void => {
    if (this.state.failure !== null) {
      this.update({ failure: null })
    }
  }

  /** Resolves once Git has answered every tap; false when it refused one of them. */
  readonly settled = async (): Promise<boolean> => {
    // Counted, because the shown failure can be cleared while other files are still being sent.
    const { refusals } = this
    while (this.sending !== null) {
      await this.sending
    }
    return this.refusals === refusals
  }

  add(client: RpcClient | null, moves: readonly StagingMove[]): void {
    this.client = client
    const paths = new Set(moves.map((move) => move.path))
    const gitPaths = new Set(moves.flatMap((move) => move.gitPaths))
    // The last tap on a file wins over one Git has not been asked for yet, unless that one moves more.
    const replaced = new Set(
      this.unsent.filter((move) => move.gitPaths.every((path) => gitPaths.has(path)))
    )
    this.unsent = [...this.unsent.filter((move) => !replaced.has(move)), ...moves]
    this.update({
      moves: [...this.state.moves.filter((move) => !replaced.has(move)), ...moves],
      failure: withoutPaths(this.state.failure, paths)
    })
    if (this.sending === null) {
      void this.run()
    }
  }

  private async run(): Promise<void> {
    this.runs += 1
    const run = this.runs
    while (this.unsent.length > 0) {
      const { to } = this.unsent[0]!
      const turn = this.unsent.findIndex((move) => move.to !== to)
      // Taps made while Git was busy go together, so a fast run costs a few round trips.
      this.sending = this.send(this.unsent.splice(0, turn === -1 ? this.unsent.length : turn), to)
      await this.sending
    }
    this.sending = null
    // A read that began before Git had them could put a row back.
    await this.queryClient.cancelQueries(
      { queryKey: this.statusKey(), exact: true },
      { silent: true }
    )
    const sentAt = Date.now()
    await sleep(READ_AFTER_MS)
    // Tapped again since: that run reads for these too.
    const superseded = () => run !== this.runs
    if (superseded()) {
      return
    }
    const listed = await this.readRowsSince(sentAt)
    if (superseded()) {
      return
    }
    if (!listed) {
      this.keepMovedRows()
    }
    this.update({ moves: [] })
  }

  private async send(moves: readonly StagingMove[], to: StagingSide): Promise<void> {
    try {
      const branch = this.shownStatus()?.branch
      // A checkout on the computer since the tap: these files belong to the other branch.
      if (branch && moves.some((move) => move.branch && move.branch !== branch)) {
        throw new Error(
          translate('sourceControl.staging.branchChanged', 'The branch changed on your computer.')
        )
      }
      await sendMoves(
        this.client,
        this.target.worktree ?? '',
        to,
        moves.flatMap((move) => move.gitPaths)
      )
    } catch (error) {
      const failed = new Set(moves)
      const before = this.state.failure
      this.refusals += 1
      this.update({
        moves: this.state.moves.filter((move) => !failed.has(move)),
        failure: {
          to,
          paths: new Set([
            ...(before?.to === to ? before.paths : []),
            ...moves.map((move) => move.path)
          ]),
          reason: error instanceof Error ? error.message : ''
        }
      })
      if (this.listeners.size > 0) {
        triggerError()
      }
    }
  }

  private statusKey() {
    return hostQueryKey(this.hostId, gitStatusQuery.family, this.target, {})
  }

  private shownStatus() {
    const read = this.queryClient.getQueryData<GitStatusRead>(this.statusKey())
    return read?.kind === 'ready' ? read.status : undefined
  }

  /** Whether the shown rows are from a read that began after `time`. */
  private async readRowsSince(time: number): Promise<boolean> {
    const { client } = this
    const shown = this.queryClient.getQueryState<GitStatusRead>(this.statusKey())
    const read =
      shown?.data && shown.dataUpdatedAt > time
        ? shown.data
        : client &&
          (await readHostQueryLive(
            this.queryClient,
            gitStatusQuery,
            { hostId: this.hostId, client },
            this.target,
            {},
            { replace: false }
          ).catch(() => null))
    return read?.kind === 'ready' && !read.keptRows
  }

  /** Without a newer read, the rows Git accepted stay where the person put them. */
  private keepMovedRows(): void {
    const key = this.statusKey()
    this.queryClient.setQueryData<GitStatusRead>(
      key,
      (shown) => {
        if (shown?.kind !== 'ready') {
          return shown
        }
        const entries = withStagingMoves(shown.status.entries, this.state.moves)
        return { ...shown, status: { ...shown.status, entries } }
      },
      { updatedAt: this.queryClient.getQueryState(key)?.dataUpdatedAt }
    )
  }

  private update(next: Partial<StagingState>): void {
    this.state = { ...this.state, ...next }
    for (const listener of this.listeners) {
      listener()
    }
  }
}

function withoutPaths(
  failure: StagingFailure | null,
  retried: ReadonlySet<string>
): StagingFailure | null {
  if (failure === null) {
    return null
  }
  const paths = new Set([...failure.paths].filter((path) => !retried.has(path)))
  return paths.size === failure.paths.size ? failure : paths.size > 0 ? { ...failure, paths } : null
}

async function sendMoves(
  client: RpcClient | null,
  worktreeId: string,
  to: StagingSide,
  filePaths: string[]
): Promise<void> {
  if (client?.getState() !== 'connected') {
    throw new Error(translate('common.waitingForHost', 'Waiting for host…'))
  }
  const worktree = `id:${worktreeId}`
  const options = { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  const failed = translate('sourceControl.runners.actionFailed', 'Source control action failed')
  if (filePaths.length === 1) {
    const run = to === 'staged' ? gitStageRun : gitUnstageRun
    const reply = await run.request(client, { worktree, filePath: filePaths[0]! }, options)
    interpretOrThrowRefusalMessage(() => run.interpret(reply), failed)
    return
  }
  const run = to === 'staged' ? gitBulkStageRun : gitBulkUnstageRun
  const reply = await run.request(client, { worktree, filePaths }, options)
  interpretOrThrowRefusalMessage(() => run.interpret(reply), failed)
}

export function moveFailedText(to: StagingSide, path: string, t: Translate): string {
  const name = getRuntimePathBasename(path)
  return to === 'staged'
    ? t('sourceControl.staging.stageFailed', 'Couldn’t stage {{name}}.', { name })
    : t('sourceControl.staging.unstageFailed', 'Couldn’t unstage {{name}}.', { name })
}

/** What did not move in one sentence, then Git's own words. */
export function stagingFailureText({ to, paths, reason }: StagingFailure, t: Translate): string {
  const [path] = paths
  const what =
    paths.size === 1 && path !== undefined
      ? moveFailedText(to, path, t)
      : to === 'staged'
        ? t('sourceControl.staging.stageSomeFailed', 'Couldn’t stage some files.')
        : t('sourceControl.staging.unstageSomeFailed', 'Couldn’t unstage some files.')
  return reason ? `${what}\n${reason}` : what
}
