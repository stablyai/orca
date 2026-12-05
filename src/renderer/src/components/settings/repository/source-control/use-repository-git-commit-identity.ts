import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RepoCommitIdentity } from '@/runtime/source-control/references/repo-commit-identity'
import { GIT_COMMIT_IDENTITY_CHANGED_EVENT } from '@/runtime/source-control/git/runtime-git-commit-identity'
import {
  readRepoCommitIdentity,
  writeRepoCommitIdentity
} from '@/runtime/source-control/references/repo-commit-identity'
import type { Translate } from '@/i18n/use-translate'
import {
  localDraft,
  matchesSavedIdentity,
  normalizedDraft,
  type CommitIdentityValues
} from './repository-git-commit-identity-draft'
import { repositoryGitCommitIdentityErrorCopy } from './repository-git-commit-identity-error-copy'

type QueuedIntent = { draft: CommitIdentityValues; value: CommitIdentityValues | null }

const pendingWrites = new Map<string, Promise<void>>()
const conflictedDrafts = new Map<string, CommitIdentityValues>()

export function useRepositoryGitCommitIdentity(
  repo: Repo,
  targetKey: string,
  visible: boolean,
  t: Translate
) {
  const [identity, setIdentity] = useState<RepoCommitIdentity | null>(null)
  const [draft, setDraft] = useState<CommitIdentityValues>(
    () => conflictedDrafts.get(targetKey) ?? { name: '', email: '' }
  )
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(() => conflictedDrafts.has(targetKey))
  const conflictMessage = conflict
    ? t(
        'settings.commitIdentity.conflict',
        'Git identity changed outside Orca. Reloading discards your unsaved input and shows the current values before you save again.'
      )
    : null
  const [reloading, setReloading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const mountedRef = useRef(false)
  const savedRef = useRef<RepoCommitIdentity | null>(null)
  const draftRef = useRef(draft)
  const queuedRef = useRef<QueuedIntent | null>(null)
  const runningRef = useRef(false)
  const conflictRef = useRef(conflict)
  const editedRef = useRef(false)
  const commitOnUnmountRef = useRef<() => void>(() => {})

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      commitOnUnmountRef.current()
    }
  }, [])

  useEffect(() => {
    if (!visible || identity) {
      return
    }
    let active = true
    setLoading(true)
    setLoadError(null)
    void (pendingWrites.get(targetKey) ?? Promise.resolve())
      .then(() => readRepoCommitIdentity(repo))
      .then(
        (result) => {
          if (!active) {
            return
          }
          savedRef.current = result
          setIdentity(result)
          const retainedDraft = conflictedDrafts.get(targetKey)
          const nextDraft = retainedDraft ?? localDraft(result)
          draftRef.current = nextDraft
          setDraft(nextDraft)
          conflictRef.current = Boolean(retainedDraft)
          setConflict(Boolean(retainedDraft))
          editedRef.current = false
          setLoading(false)
        },
        (reason: unknown) => {
          if (!active) {
            return
          }
          const retainedDraft = conflictedDrafts.get(targetKey)
          if (retainedDraft) {
            draftRef.current = retainedDraft
            setDraft(retainedDraft)
            conflictRef.current = true
            setConflict(true)
          }
          setLoadError(repositoryGitCommitIdentityErrorCopy(reason, t, 'read'))
          setLoading(false)
        }
      )
    return () => {
      active = false
    }
  }, [visible, identity, readAttempt, repo, targetKey, t])

  const setDraftValue = (field: 'name' | 'email', value: string): void => {
    if (reloading) {
      return
    }
    const nextDraft = { ...draftRef.current, [field]: value }
    draftRef.current = nextDraft
    editedRef.current = true
    if (conflictRef.current) {
      conflictedDrafts.set(targetKey, nextDraft)
    }
    setDraft(nextDraft)
    setError(null)
  }

  const saveQueued = async (): Promise<void> => {
    if (runningRef.current) {
      return
    }
    runningRef.current = true
    if (mountedRef.current) {
      setSaving(true)
    }
    await (async () => {
      while (queuedRef.current && !conflictRef.current) {
        const queued = queuedRef.current
        queuedRef.current = null
        const currentSaved = savedRef.current
        if (!currentSaved) {
          break
        }
        if (matchesSavedIdentity(currentSaved, queued.value)) {
          continue
        }
        try {
          // Compare with the last acknowledged pair at send time, not the page's initial state.
          const result = await writeRepoCommitIdentity(repo, queued.value, currentSaved.local)
          if (result.status === 'conflict') {
            queuedRef.current = null
            conflictRef.current = true
            conflictedDrafts.set(targetKey, draftRef.current)
            if (mountedRef.current) {
              setConflict(true)
              setError(null)
            } else {
              toast.error(
                t('settings.commitIdentity.saveFailed', 'Could not save Git commit identity'),
                {
                  description: `${repo.displayName}: ${t(
                    'settings.commitIdentity.conflictOffPage',
                    'Your draft is kept in this project’s Git commit identity settings. Return there and select Reload to review the current values.'
                  )}`
                }
              )
            }
            break
          }
          savedRef.current = result.identity
          window.dispatchEvent(
            new CustomEvent(GIT_COMMIT_IDENTITY_CHANGED_EVENT, {
              detail: { repoId: repo.id, hostId: getRepoExecutionHostId(repo) }
            })
          )
          if (draftRef.current === queued.draft) {
            const cleanDraft = localDraft(result.identity)
            draftRef.current = cleanDraft
            editedRef.current = false
            if (mountedRef.current) {
              setDraft(cleanDraft)
              setError(null)
            }
          }
          if (mountedRef.current) {
            setIdentity(result.identity)
          }
        } catch (reason) {
          if (queuedRef.current) {
            continue
          }
          const message = repositoryGitCommitIdentityErrorCopy(reason, t, 'write')
          if (mountedRef.current) {
            setError(message)
          } else {
            toast.error(
              t('settings.commitIdentity.saveFailed', 'Could not save Git commit identity'),
              {
                description: message
              }
            )
          }
          break
        }
      }
    })().finally(() => {
      queuedRef.current = null
      runningRef.current = false
      if (mountedRef.current) {
        setSaving(false)
      }
    })
  }

  const requestSave = (explicit = false): void => {
    if (conflictRef.current || !savedRef.current) {
      return
    }
    const currentDraft = draftRef.current
    const savedDraft = localDraft(savedRef.current)
    const clearExplicitly =
      (explicit || editedRef.current) &&
      !currentDraft.name.trim() &&
      !currentDraft.email.trim() &&
      !matchesSavedIdentity(savedRef.current, null)
    if (
      !runningRef.current &&
      currentDraft.name === savedDraft.name &&
      currentDraft.email === savedDraft.email &&
      !clearExplicitly
    ) {
      if (mountedRef.current) {
        setError(null)
      }
      return
    }
    const next = normalizedDraft(currentDraft)
    if (next === 'partial') {
      const message = t(
        'settings.commitIdentity.completePair',
        'Enter both values, or leave both blank to use Git defaults.'
      )
      if (mountedRef.current) {
        setError(message)
      } else {
        toast.error(t('settings.commitIdentity.saveFailed', 'Could not save Git commit identity'), {
          description: message
        })
      }
      return
    }
    queuedRef.current = { draft: currentDraft, value: next }
    if (!runningRef.current) {
      const operation = saveQueued()
      pendingWrites.set(targetKey, operation)
      void operation.finally(() => {
        if (pendingWrites.get(targetKey) === operation) {
          pendingWrites.delete(targetKey)
        }
      })
    }
  }

  const reload = async (): Promise<void> => {
    if (reloading) {
      return
    }
    setReloading(true)
    await (async () => {
      try {
        const fresh = await readRepoCommitIdentity(repo)
        if (!mountedRef.current) {
          return
        }
        savedRef.current = fresh
        setIdentity(fresh)
        const nextDraft = localDraft(fresh)
        draftRef.current = nextDraft
        setDraft(nextDraft)
        conflictedDrafts.delete(targetKey)
        conflictRef.current = false
        editedRef.current = false
        queuedRef.current = null
        setConflict(false)
        setError(null)
        setLoadError(null)
      } catch (reason) {
        // Failed reload keeps the draft and conflict intact; only the transient reason is shown.
        if (mountedRef.current) {
          setError(repositoryGitCommitIdentityErrorCopy(reason, t, 'read'))
        }
      }
    })().finally(() => mountedRef.current && setReloading(false))
  }

  useEffect(() => {
    commitOnUnmountRef.current = requestSave
  })

  return {
    identity,
    draft,
    loading,
    loadError,
    error,
    conflict,
    conflictMessage,
    reloading,
    saving,
    retryRead: () => setReadAttempt((attempt) => attempt + 1),
    setDraftValue,
    requestSave,
    reload
  }
}
