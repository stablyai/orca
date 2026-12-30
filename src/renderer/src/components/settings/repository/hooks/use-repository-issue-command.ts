import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  readRuntimeIssueCommand,
  writeRuntimeIssueCommand
} from '@/runtime/repo-hooks/runtime-hooks-client'
import type { RepoCommandKind } from '#shared/workspace-setup/repo-command-kind'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { watchRefusedWslRead } from '@/runtime/hosts/wsl/wsl-refused-read-watch'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'

type IssueCommandSave = {
  /** Undefined once the write failed, so the stored text is unknown and any draft is sent again. */
  draft: string | undefined
  written: Promise<void>
}

function createIssueCommandSaveScope(
  hostId: ExecutionHostId,
  repoId: string,
  kind: RepoCommandKind
) {
  const unread: IssueCommandSave = { draft: undefined, written: Promise.resolve() }
  const scope = {
    // Unknown content must never be saved over: an empty draft would delete a hidden override.
    canSave: false,
    readAnswered: Promise.withResolvers<void>(),
    latestSave: unread,
    /** Sends at once and lets the host order the writes: one held back here is lost if the window closes. */
    save(draft: string): IssueCommandSave {
      // Compare with the last text sent, not confirmed: a revert can equal the text before a pending write.
      if (draft === scope.latestSave.draft) {
        return scope.latestSave
      }
      const save: IssueCommandSave = {
        draft,
        written: writeRuntimeIssueCommand(hostId, repoId, draft, {
          wakeWslDistro: true,
          kind
        }).catch((error) => {
          save.draft = undefined
          throw error
        })
      }
      scope.latestSave = save
      return save
    }
  }
  return scope
}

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
  commitIssueCommand: () => Promise<boolean>
} {
  const [issueCommandDraft, setIssueCommandDraft] = useState('')
  const [hasSharedIssueCommand, setHasSharedIssueCommand] = useState(false)
  const [issueCommandSaveError, setIssueCommandSaveError] = useState<string | null>(null)
  const [issueCommandReadOnly, setIssueCommandReadOnly] = useState(false)
  const [issueCommandStoppedDistro, setIssueCommandStoppedDistro] = useState<string | null>(null)
  const issueCommandDraftRef = useRef(issueCommandDraft)
  const saveScopeRef = useRef<ReturnType<typeof createIssueCommandSaveScope> | null>(null)
  const stoppedDraftRef = useRef<string | null>(null)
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
    stoppedDraftRef.current = null
    const scope = createIssueCommandSaveScope(selectedHostId, repoId, kind)
    saveScopeRef.current = scope
    // A refused read is re-asked once its distro runs: main's signal here, a bounded re-poll for a paired host.
    const stopWatching = watchRefusedWslRead({
      hostId: selectedHostId,
      read: () => readRuntimeIssueCommand(selectedHostId, repoId, { kind }),
      refusedDistro: (result) => (result.status === 'error' ? result.refusedWslDistro : undefined),
      onResult: (result) => {
        scope.readAnswered.resolve()
        if (result.status === 'error') {
          setIssueCommandReadOnly(true)
          setIssueCommandStoppedDistro(result.refusedWslDistro ?? null)
          return
        }
        const localContent = result.localContent ?? ''
        scope.canSave = true
        setIssueCommandReadOnly(false)
        setIssueCommandStoppedDistro(null)
        if (kind === 'review') {
          setIssueCommandSaveError(null)
        }
        // Text typed while the read was pending is the user's; the read fills only an empty box.
        if (!issueCommandDraftRef.current.trim()) {
          updateIssueCommandDraft(localContent)
        }
        setHasSharedIssueCommand(Boolean(result.sharedContent))
        scope.latestSave = { draft: localContent, written: Promise.resolve() }
      },
      onError: () => {
        scope.readAnswered.resolve()
        // A failed read stays editable, as before; only a refused one is known to hide content.
        scope.canSave = true
        setHasSharedIssueCommand(false)
        scope.latestSave = { draft: '', written: Promise.resolve() }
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
      saveScopeRef.current = null
      scope.readAnswered.resolve()
      if (scope.canSave) {
        void scope.save(issueCommandDraftRef.current.trim()).written.catch((error) => {
          console.error(
            `[RepositoryHooksSection] Failed to save ${kind} command on unmount:`,
            error
          )
        })
      }
    }
  }, [kind, repoHostIdentity, repoId, selectedHostId, updateIssueCommandDraft])

  const commitIssueCommand = useCallback(async (): Promise<boolean> => {
    const scope = saveScopeRef.current
    if (!scope?.canSave) {
      // An empty draft has nothing to lose; typed text before a refused read cannot be saved.
      return issueCommandDraftRef.current.trim() === ''
    }
    const trimmed = issueCommandDraftRef.current.trim()
    updateIssueCommandDraft(trimmed)
    const save = scope.save(trimmed)
    // A late answer to an older save must not replace the newest one's inline error.
    const isNewest = () => saveScopeRef.current === scope && scope.latestSave === save
    try {
      await save.written
      if (isNewest()) {
        setIssueCommandSaveError(null)
        stoppedDraftRef.current = null
      }
      return true
    } catch (error) {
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
      if (isNewest()) {
        setIssueCommandSaveError(message)
      }
      toast.error(message)
      return false
    }
  }, [kind, updateIssueCommandDraft])
  useSaveBeforeWindowClose(issueCommandDraft, async (automatic, closeWaits) => {
    const draft = issueCommandDraftRef.current.trim()
    const scope = saveScopeRef.current
    // Text typed before the first read answers cannot be saved until it does.
    if (draft) {
      await scope?.readAnswered.promise
    }
    let saved = true
    if (saveScopeRef.current === scope) {
      saved = await commitIssueCommand()
    }
    if (automatic === false && closeWaits() && stoppedDraftRef.current !== draft && !saved) {
      stoppedDraftRef.current = draft
      return false
    }
    return true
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
