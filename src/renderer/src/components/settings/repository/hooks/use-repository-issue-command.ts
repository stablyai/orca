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

function createIssueCommandSaveScope(hostId: ExecutionHostId, repoId: string) {
  let pending = Promise.resolve()
  const scope: {
    canSave: boolean
    lastCommitted: string | undefined
    readAnswered: PromiseWithResolvers<void>
    save: (draft: string) => Promise<void>
  } = {
    // Unknown content must never be saved over: an empty draft would delete a hidden override.
    canSave: false,
    lastCommitted: undefined,
    readAnswered: Promise.withResolvers<void>(),
    save(draft: string): Promise<void> {
      const attempt = pending.then(async () => {
        // Compare after older writes settle: a revert can equal the value before an in-flight save.
        if (draft === scope.lastCommitted) {
          return
        }
        scope.lastCommitted = undefined
        await writeRuntimeIssueCommand(hostId, repoId, draft, { wakeWslDistro: true })
        scope.lastCommitted = draft
      })
      pending = attempt.catch(() => {})
      return attempt
    }
  }
  return scope
}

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
  const saveScopeRef = useRef<ReturnType<typeof createIssueCommandSaveScope> | null>(null)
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
    const scope = createIssueCommandSaveScope(selectedHostId, repoId)
    saveScopeRef.current = scope
    // A refused read is re-asked once its distro runs: main's signal here, a bounded re-poll for a paired host.
    const stopWatching = watchRefusedWslRead({
      hostId: selectedHostId,
      read: () => readRuntimeIssueCommand(selectedHostId, repoId),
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
        // Text typed while the read was pending is the user's; the read fills only an empty box.
        if (!issueCommandDraftRef.current.trim()) {
          updateIssueCommandDraft(localContent)
        }
        setHasSharedIssueCommand(Boolean(result.sharedContent))
        scope.lastCommitted = localContent
      },
      onError: () => {
        scope.readAnswered.resolve()
        // A failed read stays editable, as before; only a refused one is known to hide content.
        scope.canSave = true
        setHasSharedIssueCommand(false)
        scope.lastCommitted = ''
      }
    })

    return () => {
      stopWatching()
      saveScopeRef.current = null
      scope.readAnswered.resolve()
      if (scope.canSave) {
        void scope.save(issueCommandDraftRef.current.trim()).catch((error) => {
          console.error('[RepositoryHooksSection] Failed to save issue command on unmount:', error)
        })
      }
    }
  }, [repoHostIdentity, repoId, selectedHostId, updateIssueCommandDraft])

  const commitIssueCommand = useCallback(async (): Promise<void> => {
    const scope = saveScopeRef.current
    if (!scope?.canSave) {
      return
    }
    const trimmed = issueCommandDraftRef.current.trim()
    updateIssueCommandDraft(trimmed)
    try {
      await scope.save(trimmed)
      if (saveScopeRef.current === scope) {
        setIssueCommandSaveError(null)
      }
    } catch (error) {
      if (saveScopeRef.current !== scope) {
        return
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
  }, [updateIssueCommandDraft])
  useSaveBeforeWindowClose(issueCommandDraft, async () => {
    const scope = saveScopeRef.current
    // Text typed before the first read answers cannot be saved until it does.
    if (issueCommandDraft.trim()) {
      await scope?.readAnswered.promise
    }
    if (saveScopeRef.current === scope) {
      await commitIssueCommand()
    }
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
