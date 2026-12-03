import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { ORCA_TERMINAL_COMMAND_FINISHED_EVENT } from '@/lib/terminal/output/terminal-command-finished-event'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import type { GitStatusMetadataChangedEvent } from '../../../../../../shared/worktree/types'
import {
  GIT_COMMIT_IDENTITY_CHANGED_EVENT,
  readRuntimeGitCommitIdentity,
  type GitCommitIdentityPreview
} from '@/runtime/source-control/git/runtime-git-commit-identity'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { gitStatusSignalRecipientTest } from '../sync/git-status-signal-attribution'
import { commitIdentityContextKey } from './commit-identity-context-key'

type IdentityState = { key: string; preview: GitCommitIdentityPreview }

function createPreviewRefreshScheduler(refresh: () => void): {
  schedule: () => void
  flush: () => void
  dispose: () => void
} {
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  return {
    schedule: () => {
      if (disposed || !isWindowVisible() || timer !== undefined) {
        return
      }
      timer = setTimeout(() => {
        timer = undefined
        refresh()
      }, 75)
    },
    flush: () => {
      if (disposed) {
        return
      }
      cancel()
      refresh()
    },
    dispose: () => {
      disposed = true
      cancel()
    }
  }
}

export function useCommitIdentityPreview(
  context: RuntimeGitContext | null,
  visible: boolean,
  repoId: string | null,
  branchName: string
): GitCommitIdentityPreview | null {
  const [state, setState] = useState<IdentityState | null>(null)
  const [revision, setRevision] = useState(0)
  const readVersion = useRef(0)
  const contextKey = context ? commitIdentityContextKey(context) : null
  const key = contextKey ? `${contextKey}\0${branchName}` : null

  useLayoutEffect(() => {
    setState(null)
  }, [key])

  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    return () => {
      readVersion.current += 1
    }
  }, [visible])

  useEffect(() => {
    if (!visible || !context || !key || !isWindowVisible()) {
      return
    }
    let cancelled = false
    const version = ++readVersion.current
    void readRuntimeGitCommitIdentity(context)
      .then((preview) => {
        if (!cancelled && readVersion.current === version) {
          setState({ key, preview })
        }
      })
      .catch(() => {
        if (!cancelled && readVersion.current === version) {
          setState({ key, preview: { status: 'unavailable' } })
        }
      })
    return () => {
      cancelled = true
    }
  }, [context, key, revision, visible])

  useEffect(() => {
    if (!visible || !context || !key) {
      return
    }
    const refresh = () => {
      if (!isWindowVisible()) {
        return
      }
      readVersion.current += 1
      setRevision((value) => value + 1)
    }
    const scheduler = createPreviewRefreshScheduler(refresh)
    const onIdentityChanged = (event: Event) => {
      const detail: unknown = event instanceof CustomEvent ? event.detail : null
      const changedRepoId =
        typeof detail === 'object' &&
        detail !== null &&
        'repoId' in detail &&
        typeof detail.repoId === 'string'
          ? detail.repoId
          : null
      if (changedRepoId && changedRepoId !== repoId) {
        return
      }
      if (event instanceof CustomEvent) {
        scheduler.schedule()
      } else {
        scheduler.flush()
      }
    }
    const onMetadataChanged = (signal: GitStatusMetadataChangedEvent) => {
      if (!isWindowVisible() || !repoId || !context.worktreeId || signal.repoId !== repoId) {
        return
      }
      const knownPaths = (id: string): readonly string[] =>
        (selectWorktreesByRepo(useAppStore.getState())[id] ?? []).map((worktree) => worktree.path)
      if (
        gitStatusSignalRecipientTest(
          signal,
          knownPaths
        )(normalizeRuntimePathForComparison(context.worktreePath))
      ) {
        scheduler.schedule()
      }
    }
    const onCommandFinished = (event: Event) => {
      const detail: unknown = event instanceof CustomEvent ? event.detail : null
      if (
        typeof detail === 'object' &&
        detail !== null &&
        'worktreeId' in detail &&
        detail.worktreeId === context.worktreeId
      ) {
        scheduler.schedule()
      }
    }
    const unsubscribe = window.api?.worktrees?.onGitStatusMetadataChanged?.(onMetadataChanged)
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onCommandFinished)
    window.addEventListener(GIT_COMMIT_IDENTITY_CHANGED_EVENT, onIdentityChanged)
    window.addEventListener('focus', scheduler.schedule)
    document.addEventListener('visibilitychange', scheduler.schedule)
    return () => {
      scheduler.dispose()
      unsubscribe?.()
      window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onCommandFinished)
      window.removeEventListener(GIT_COMMIT_IDENTITY_CHANGED_EVENT, onIdentityChanged)
      window.removeEventListener('focus', scheduler.schedule)
      document.removeEventListener('visibilitychange', scheduler.schedule)
    }
  }, [visible, repoId, context, key])

  return visible && state?.key === key ? state.preview : null
}
