import { useEffect, useRef, useState } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import {
  takeReadWake,
  takeUserOpen,
  useUserOpenRead,
  userOpenKey
} from '../../query/user-open-intent'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileGitChangedFile } from '../branches/git-compare-reply-schema'
import { gitCommitCompareRead, gitRemoteCommitUrlRead } from '../git/mobile-git-read-operations'

// A failed refresh keeps the files already shown and adds its error.
type FilesState = { files: MobileGitChangedFile[] | null; error: string | null }

/** Keys the tap opening a commit notes, so its files and web-link reads may start a stopped WSL distro. */
export const commitFilesOpenKey = (worktreeId: string, sha: string) =>
  userOpenKey('git-commit-files', worktreeId, sha)
export const commitUrlOpenKey = (worktreeId: string, sha: string) =>
  userOpenKey('git-commit-url', worktreeId, sha)

/** One commit's changed files and web link, read again whenever the host connects. */
export function useMobileCommitReads({
  client,
  connState,
  worktreeId,
  commitId
}: {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  commitId: string
}) {
  const [files, setFiles] = useState<FilesState>({ files: null, error: null })
  const [filesReload, setFilesReload] = useState(0)
  const [webUrl, setWebUrl] = useState<string | null>(null)
  const filesReloadReadRef = useRef(0)
  const connected = client !== null && connState === 'connected'

  useEffect(() => {
    if (!client || connState !== 'connected') {
      // A Retry made offline is spent, so the reconnect's read stays passive.
      filesReloadReadRef.current = filesReload
      return
    }
    let stale = false
    setFiles((prev) => ({ files: prev.files, error: null }))
    const wake = takeReadWake(
      filesReloadReadRef,
      commitFilesOpenKey(worktreeId, commitId),
      filesReload
    )
    void gitCommitCompareRead
      .request(client, {
        worktree: `id:${worktreeId}`,
        commitId,
        ...(wake ? { wakeWslDistro: true } : {})
      })
      .then((reply) => {
        const compared = gitCommitCompareRead.interpret(reply)
        // Why: a failed comparison still replies with empty entries; show it as an error, not an empty commit.
        const status = compared.summary?.status
        if (status !== undefined && status !== 'ready') {
          throw new Error(
            compared.summary?.errorMessage ||
              translate(
                'sourceControl.gitHistoryList.loadFilesFailed',
                'Unable to load commit files'
              )
          )
        }
        if (!stale) {
          setFiles({ files: compared.entries, error: null })
        }
      })
      .catch((err) => {
        if (!stale) {
          setFiles((prev) => ({
            files: prev.files,
            error:
              err instanceof Error
                ? err.message
                : translate(
                    'sourceControl.gitHistoryList.loadFilesFailed',
                    'Unable to load commit files'
                  )
          }))
        }
      })
    return () => {
      stale = true
    }
  }, [client, connState, commitId, filesReload, worktreeId])

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    const wake = takeUserOpen(commitUrlOpenKey(worktreeId, commitId))
    void gitRemoteCommitUrlRead
      .request(client, {
        worktree: `id:${worktreeId}`,
        sha: commitId,
        ...(wake ? { wakeWslDistro: true } : {})
      })
      .then((reply) => {
        const url = gitRemoteCommitUrlRead.interpret(reply)
        if (!stale) {
          setWebUrl(url)
        }
      })
      // No remote, a provider without commit pages, or an older host: the item stays hidden.
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [client, connState, commitId, worktreeId])
  useUserOpenRead(commitFilesOpenKey(worktreeId, commitId), connected)
  useUserOpenRead(commitUrlOpenKey(worktreeId, commitId), connected)

  return { connected, files, webUrl, retryFiles: () => setFilesReload((value) => value + 1) }
}
