import { codexLaunchAccountPin } from '../../../../../../../shared/agent-accounts/launch-account-pin'
import { parseWslUncPath } from '../../../../../../../shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../../../../../../shared/worktree/id'
import { getSystemCodexHomePath } from '../../../../../../codex/configuration/homes/codex-home-paths'
import { adoptCodexThreadProviderInWorker } from '../../../../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { WorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { RuntimeStore } from '../../../../../construction/runtime-store-contract'

/**
 * A moved Codex worker resumes under the provider of the home it launches in here: its pinned
 * login (a coordinator's gateway, or a saved account), else this host's own Codex. Best effort.
 */
export async function adoptMovedCodexThread(args: {
  session: WorkerResumeSession
  worktreeId: string
  accountEnv: Readonly<Record<string, string>> | undefined
  store: Pick<RuntimeStore, 'getRepo'>
}): Promise<void> {
  if (args.session.agent !== 'codex') {
    return
  }
  const repoId = splitWorktreeId(args.worktreeId)?.repoId
  // Another host's agent keeps its own index; this host cannot write it here.
  if (!repoId || args.store.getRepo(repoId)?.connectionId) {
    return
  }
  const home =
    codexLaunchAccountPin(args.accountEnv) ??
    (process.env.CODEX_HOME?.trim() || getSystemCodexHomePath())
  // A WSL home's index lives in a distro this start may not wake.
  if (parseWslUncPath(home)) {
    return
  }
  await adoptCodexThreadProviderInWorker({
    codexHomePath: home,
    sqliteHomeEnv: process.env.CODEX_SQLITE_HOME ?? null,
    threadId: args.session.providerSession.id,
    rolloutPath: args.session.providerSession.transcriptPath ?? null
  }).catch((error: unknown) =>
    console.warn('[orchestration] could not set a moved Codex thread to this host provider', error)
  )
}
