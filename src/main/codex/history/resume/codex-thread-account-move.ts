import { realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'
import { assertMatchingExistingTarget } from '../rollouts/codex-rollout-comparison'
import { isSameDirectory } from '../shared-store/codex-account-history-fastpath'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'

type CodexThreadAccountMove = {
  threadId: string
  fromHome: string
  toHome: string
  signal?: AbortSignal
}

function sharesWriterLocks(fromHome: string, toHome: string): Promise<boolean> {
  return isSameDirectory(join(fromHome, WRITER_LOCKS), join(toHome, WRITER_LOCKS))
}

async function scopedCodexThreadTransfer(args: CodexThreadAccountMove): Promise<{
  source: string | null
  alreadyThere: boolean
}> {
  const { signal } = args
  signal?.throwIfAborted()
  const fromSessions = join(args.fromHome, 'sessions')
  const toSessions = join(args.toHome, 'sessions')
  const sharedSessions = await isSameDirectory(fromSessions, toSessions)
  const from = readCodexThreadInHome(args.threadId, args.fromHome, signal)
  const to = sharedSessions
    ? from.then((path) => path && join(toSessions, relative(fromSessions, path)))
    : readCodexThreadInHome(args.threadId, args.toHome, signal)
  const [source, destination] = await Promise.all([from, to])
  signal?.throwIfAborted()
  if (destination && source) {
    const [sourcePath, destinationPath] = await Promise.all([
      realpath(source),
      realpath(destination)
    ])
    await assertMatchingExistingTarget(sourcePath, destinationPath, {
      signal,
      checkSharedWriterLock: async () => {
        if (!(await sharesWriterLocks(args.fromHome, args.toHome))) {
          throw new Error('The accounts share this chat’s history without a shared writer lock.')
        }
      }
    })
    signal?.throwIfAborted()
    return { source, alreadyThere: true }
  }
  const root = await realpath(getOrcaUserDataPath())
  const sessions = join(args.toHome, 'sessions')
  const resolved = await realpath(sessions).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return realpath(args.toHome)
  })
  signal?.throwIfAborted()
  if (!isPathInsideOrEqual(root, resolved)) {
    throw new Error('This chat’s history is unavailable in System default.')
  }
  if (destination) {
    throw new Error('The latest copy of this chat’s history could not be verified.')
  }
  return { source, alreadyThere: false }
}

export async function assertCodexThreadAccountDestination(
  args: CodexThreadAccountMove & { requireSource?: boolean }
): Promise<void> {
  const { source } = await scopedCodexThreadTransfer(args)
  if (!source && args.requireSource) {
    throw new Error('The latest copy of this chat’s history is unavailable.')
  }
}

export async function assertCodexThreadAlreadyInHome(
  threadId: string,
  home: string
): Promise<void> {
  if (!(await readCodexThreadInHome(threadId, home))) {
    throw new Error('This chat’s history is unavailable in System default.')
  }
}

function readCodexThreadInHome(threadId: string, home: string, signal?: AbortSignal) {
  return resolveSessionFilePath(
    'codex',
    threadId,
    { codexSessionsDirs: [join(home, 'sessions')], strictErrors: true },
    signal
  )
}

/** Codex resumes a thread only from a rollout in its own CODEX_HOME, and the background history
 *  bridge may not have linked it yet, so a chat moving accounts brings its rollout along first. */
export async function moveCodexThreadIntoAccountHome(
  args: CodexThreadAccountMove & { scoped?: boolean; supersedeIfUnsaved?: boolean }
): Promise<void> {
  if (args.scoped) {
    const { source, alreadyThere } = await scopedCodexThreadTransfer(args)
    if (alreadyThere || (!source && args.supersedeIfUnsaved)) {
      return
    }
    if (!source) {
      throw new Error('The latest copy of this chat’s history is unavailable.')
    }
    const transcriptPath = await realpath(source)
    const sourceHome = resolve(transcriptPath, '../../../../..')
    // Use the real destination parent, since an account's sessions can link outside Orca data.
    const targetParent = join(args.toHome, dirname(relative(sourceHome, transcriptPath)))
    const root = await realpath(getOrcaUserDataPath())
    let ancestor = targetParent
    for (;;) {
      args.signal?.throwIfAborted()
      const canonical = await realpath(ancestor).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
      if (canonical !== null) {
        if (!isPathInsideOrEqual(root, canonical)) {
          throw new Error('This chat’s history can only be moved within Orca’s account storage.')
        }
        break
      }
      const parent = dirname(ancestor)
      if (parent === ancestor) {
        throw new Error('The destination for this chat’s history is unavailable.')
      }
      ancestor = parent
    }
    const copyOnly =
      !(await sharesWriterLocks(args.fromHome, args.toHome)) ||
      !(await sharesWriterLocks(sourceHome, args.toHome))
    args.signal?.throwIfAborted()
    await prepareCodexAccountRestartResume({
      sourceHome,
      transcriptPath,
      targetHome: args.toHome,
      systemCodexHomePath: getSystemCodexHomePath(),
      scoped: { copyOnly, signal: args.signal }
    })
    return
  }
  const inTarget = await readCodexThreadInHome(args.threadId, args.toHome)
  if (inTarget) {
    return
  }
  const found =
    (await resolveSessionFilePath('codex', args.threadId, {
      codexSessionsDirs: [join(args.fromHome, 'sessions')]
    })) ?? (await resolveSessionFilePath('codex', args.threadId))
  if (!found) {
    // Never saved; Codex's own resume refusal decides what happens next.
    return
  }
  // A bridged symlink names its source; the file itself is what gets linked or copied.
  const transcriptPath = await realpath(found)
  await prepareCodexAccountRestartResume({
    // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
    sourceHome: resolve(transcriptPath, '../../../../..'),
    transcriptPath,
    targetHome: args.toHome,
    systemCodexHomePath: getSystemCodexHomePath()
  })
}
