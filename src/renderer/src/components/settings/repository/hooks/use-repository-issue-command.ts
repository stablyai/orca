import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  readRuntimeIssueCommand,
  writeRuntimeIssueCommand
} from '@/runtime/repo-hooks/runtime-hooks-client'
import type { RepoCommandKind } from '../../../../../../shared/workspace-setup/repo-command-kind'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { watchRefusedWslRead } from '@/runtime/hosts/wsl/wsl-refused-read-watch'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function useRepositoryIssueCommand({
  repoId,
  repoHostIdentity,
  selectedHostId,
  kind
}: {
  repoId: string
  repoHostIdentity: string
  selectedHostId: ExecutionHostId
  kind: RepoCommandKind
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
  // What the host holds once pending saves land; null after a failed save, so the next one is sent.
  const lastCommittedIssueCommandRef = useRef<string | null>('')
  const saveSequenceRef = useRef(0)
  // Unknown content must never be saved over: an empty draft would delete the hidden override.
  const contentUnknownRef = useRef(true)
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
    // Replies to the previous project's saves say nothing about this one.
    saveSequenceRef.current += 1
    // A refused read is re-asked once its distro runs: main's signal here, a bounded re-poll for a paired host.
    const stopWatching = watchRefusedWslRead({
      hostId: selectedHostId,
      read: () => readRuntimeIssueCommand(selectedHostId, repoId, { kind }),
      refusedDistro: (result) => (result.status === 'error' ? result.refusedWslDistro : undefined),
      onResult: (result) => {
        if (result.status === 'error') {
          setIssueCommandReadOnly(true)
          setIssueCommandStoppedDistro(result.refusedWslDistro ?? null)
          return
        }
        const localContent = result.localContent ?? ''
        contentUnknownRef.current = false
        setIssueCommandReadOnly(false)
        setIssueCommandStoppedDistro(null)
        setIssueCommandSaveError(null)
        // Text typed while the read was pending is the user's; the read fills only an empty box.
        if (!issueCommandDraftRef.current.trim()) {
          updateIssueCommandDraft(localContent)
        }
        setHasSharedIssueCommand(Boolean(result.sharedContent))
        lastCommittedIssueCommandRef.current = localContent
      },
      onError: () => {
        // A failed read stays editable, as before; only a refused one is known to hide content.
        contentUnknownRef.current = false
        setHasSharedIssueCommand(false)
        lastCommittedIssueCommandRef.current = ''
        if (kind === 'review') {
          setIssueCommandSaveError(
            translate(
              'auto.components.settings.RepositoryHooksSection.readReviewCommandFailed',
              "Couldn't read the review command. This project's host may be running an older version of Orca."
            )
          )
        }
      }
    })

    return () => {
      stopWatching()
      const draft = issueCommandDraftRef.current.trim()
      if (!contentUnknownRef.current && draft !== lastCommittedIssueCommandRef.current) {
        // Saving the user's own edit is a user act: it may start the repo's stopped WSL distro.
        void writeRuntimeIssueCommand(selectedHostId, repoId, draft, {
          wakeWslDistro: true,
          kind
        }).catch((error) => {
          console.error(
            `[RepositoryHooksSection] Failed to save ${kind} command on unmount:`,
            error
          )
        })
      }
    }
  }, [kind, repoHostIdentity, repoId, selectedHostId, updateIssueCommandDraft])

  const commitIssueCommand = useCallback(async (): Promise<void> => {
    if (contentUnknownRef.current) {
      return
    }
    const trimmed = issueCommandDraft.trim()
    updateIssueCommandDraft(trimmed)
    // A blur with no edit saves nothing, so it never starts a stopped distro.
    if (trimmed === lastCommittedIssueCommandRef.current) {
      return
    }
    const sequence = ++saveSequenceRef.current
    // Set before the reply, so clearing the box while this save is pending still sends the clear.
    lastCommittedIssueCommandRef.current = trimmed
    try {
      await writeRuntimeIssueCommand(selectedHostId, repoId, trimmed, { wakeWslDistro: true, kind })
      if (sequence === saveSequenceRef.current) {
        setIssueCommandSaveError(null)
      }
    } catch (error) {
      if (sequence === saveSequenceRef.current) {
        lastCommittedIssueCommandRef.current = null
      }
      console.error(`[RepositoryHooksSection] Failed to write ${kind} command:`, error)
      const message =
        readIpcErrorDetail(error) ??
        (kind === 'review'
          ? translate(
              'auto.components.settings.RepositoryHooksSection.saveReviewCommandFailed',
              'Failed to save review command.'
            )
          : translate(
              'auto.components.settings.RepositoryHooksSection.saveIssueCommandFailed',
              'Failed to save GitHub issue command.'
            ))
      // The row may show another project by now; the toast still says that this edit was lost.
      if (sequence === saveSequenceRef.current) {
        setIssueCommandSaveError(message)
      }
      toast.error(message)
    }
  }, [issueCommandDraft, kind, repoId, selectedHostId, updateIssueCommandDraft])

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
