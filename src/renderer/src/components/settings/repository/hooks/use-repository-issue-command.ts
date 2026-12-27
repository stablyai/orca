import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  readRuntimeIssueCommand,
  writeRuntimeIssueCommand
} from '@/runtime/repo-hooks/runtime-hooks-client'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { watchRefusedWslRead } from '@/runtime/hosts/wsl/wsl-refused-read-watch'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'

export function useRepositoryIssueCommand({
  repoId,
  repoHostIdentity,
  selectedHostId
}: {
  repoId: string
  repoHostIdentity: string
  selectedHostId: ExecutionHostId
}): {
  issueCommandDraft: string
  setIssueCommandDraft: (value: string) => void
  hasSharedIssueCommand: boolean
  issueCommandSaveError: string | null
  /** The host could not read the command, so it is unknown; editing would overwrite it. */
  issueCommandReadOnly: boolean
  /** The stopped WSL distro that kept the command unread. */
  issueCommandStoppedDistro: string | null
  commitIssueCommand: () => Promise<void>
} {
  const [issueCommandDraft, setIssueCommandDraft] = useState('')
  const [hasSharedIssueCommand, setHasSharedIssueCommand] = useState(false)
  const [issueCommandSaveError, setIssueCommandSaveError] = useState<string | null>(null)
  const [issueCommandReadOnly, setIssueCommandReadOnly] = useState(false)
  const [issueCommandStoppedDistro, setIssueCommandStoppedDistro] = useState<string | null>(null)
  const issueCommandDraftRef = useRef(issueCommandDraft)
  /** The text the last write is saving or saved; null after a failed write, so the next commit retries. */
  const lastCommittedIssueCommandRef = useRef<string | null>('')
  const lastWriteRef = useRef(Promise.resolve())
  // Unknown content must never be saved over: an empty draft would delete the hidden override.
  const contentUnknownRef = useRef(true)
  const readAnsweredRef = useRef(Promise.resolve())
  const updateIssueCommandDraft = useCallback((value: string) => {
    issueCommandDraftRef.current = value
    setIssueCommandDraft(value)
  }, [])

  useEffect(() => {
    updateIssueCommandDraft('')
    setHasSharedIssueCommand(false)
    setIssueCommandSaveError(null)
    setIssueCommandReadOnly(false)
    setIssueCommandStoppedDistro(null)
    contentUnknownRef.current = true
    // A write stuck on the last project's host must not hold up this one's.
    lastWriteRef.current = Promise.resolve()
    const readAnswered = Promise.withResolvers<void>()
    readAnsweredRef.current = readAnswered.promise
    // A refused read is re-asked once its distro runs: main's signal here, a bounded re-poll for a paired host.
    const stopWatching = watchRefusedWslRead({
      hostId: selectedHostId,
      read: () => readRuntimeIssueCommand(selectedHostId, repoId),
      refusedDistro: (result) => (result.status === 'error' ? result.refusedWslDistro : undefined),
      onResult: (result) => {
        readAnswered.resolve()
        if (result.status === 'error') {
          setIssueCommandReadOnly(true)
          setIssueCommandStoppedDistro(result.refusedWslDistro ?? null)
          return
        }
        const localContent = result.localContent ?? ''
        contentUnknownRef.current = false
        setIssueCommandReadOnly(false)
        setIssueCommandStoppedDistro(null)
        // Text typed while the read was pending is the user's; the read fills only an empty box.
        if (!issueCommandDraftRef.current.trim()) {
          updateIssueCommandDraft(localContent)
        }
        setHasSharedIssueCommand(Boolean(result.sharedContent))
        lastCommittedIssueCommandRef.current = localContent
      },
      onError: () => {
        readAnswered.resolve()
        // A failed read stays editable, as before; only a refused one is known to hide content.
        contentUnknownRef.current = false
        setHasSharedIssueCommand(false)
        lastCommittedIssueCommandRef.current = ''
      }
    })

    return () => {
      stopWatching()
      const draft = issueCommandDraftRef.current.trim()
      if (!contentUnknownRef.current && draft !== lastCommittedIssueCommandRef.current) {
        // Saving the user's own edit is a user act: it may start the repo's stopped WSL distro.
        void lastWriteRef.current
          .then(() =>
            writeRuntimeIssueCommand(selectedHostId, repoId, draft, { wakeWslDistro: true })
          )
          .catch((error) => {
            console.error(
              '[RepositoryHooksSection] Failed to save issue command on unmount:',
              error
            )
          })
      }
    }
  }, [repoHostIdentity, repoId, selectedHostId, updateIssueCommandDraft])

  const commitIssueCommand = useCallback(async (): Promise<void> => {
    if (contentUnknownRef.current) {
      return
    }
    const trimmed = issueCommandDraftRef.current.trim()
    updateIssueCommandDraft(trimmed)
    // A blur with no edit saves nothing, so it never starts a stopped distro.
    if (trimmed === lastCommittedIssueCommandRef.current) {
      return lastWriteRef.current
    }
    const read = readAnsweredRef.current
    lastCommittedIssueCommandRef.current = trimmed
    const write = async (): Promise<void> => {
      try {
        await writeRuntimeIssueCommand(selectedHostId, repoId, trimmed, { wakeWslDistro: true })
        setIssueCommandSaveError(null)
      } catch (error) {
        // Another project's box has its own read, and its own committed text.
        if (readAnsweredRef.current === read && lastCommittedIssueCommandRef.current === trimmed) {
          lastCommittedIssueCommandRef.current = null
        }
        console.error('[RepositoryHooksSection] Failed to write issue command:', error)
        const message =
          readIpcErrorDetail(error) ??
          translate(
            'auto.components.settings.RepositoryHooksSection.saveIssueCommandFailed',
            'Failed to save GitHub issue command.'
          )
        setIssueCommandSaveError(message)
        toast.error(message)
      }
    }
    // In order, so an older save can't land over a newer one.
    lastWriteRef.current = lastWriteRef.current.then(write)
    return lastWriteRef.current
  }, [repoId, selectedHostId, updateIssueCommandDraft])
  useSaveBeforeWindowClose(issueCommandDraft, async () => {
    // Text typed before the first read answers cannot be saved until it does.
    if (issueCommandDraft.trim()) {
      await readAnsweredRef.current
    }
    await commitIssueCommand()
  })

  return {
    issueCommandDraft,
    setIssueCommandDraft: updateIssueCommandDraft,
    hasSharedIssueCommand,
    issueCommandSaveError,
    issueCommandReadOnly,
    issueCommandStoppedDistro,
    commitIssueCommand
  }
}
