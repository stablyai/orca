import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import { isLogicalClientCutoverError } from '../../../../transport/connection/logical-client-cutover-error'
import { isRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../../../../transport/rpc/unvalidated-rpc-request-port'
import type { GitHubPrRepoSlug } from '../../github-operations/github-pr-repo-slug'
import { defineHostMutation, useHostMutation } from '../../../../query/host-mutation'
import { useRefusalExpiry } from '../../../../query/offline-refusal'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import { fetchUpdatePRBody, fetchUpdatePRTitle } from '../../github-operations/github-pr-mutations'
import { fetchUpdateGitLabMR } from '../mobile-gitlab-mr-rpc'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  buildUpdatePRBodyParams,
  buildUpdatePRTitleParams,
  createPrTextEditOwnership
} from './pr-title-edit'
import {
  patchPrDetails,
  patchPrSummary,
  prQueryKeys,
  type PrQueryScope
} from '../mobile-pr-queries'

type PrTextField = 'title' | 'body'

type PrTextActionInput = {
  provider?: PrSidebarProvider
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  prNumber: number
  prRepo?: GitHubPrRepoSlug | null
  gitlabProject?: GitLabProjectRef | null
  /** The shown PR's reads, which the saved text is written into. */
  queries: PrQueryScope | null
}

type PrTextWriteVars = {
  provider: PrSidebarProvider
  worktreeId: string
  prNumber: number
  prRepo: GitHubPrRepoSlug | null
  gitlabProject: GitLabProjectRef | null
  field: PrTextField
  text: string
  /** The text shown at Save, which a refusal puts back. */
  previous: string
  /** The text the edit started from, so the save keeps what others wrote since. */
  base: string
  /** Bodies of this edit that may already be saved; each send adds its own. */
  sentBodies: string[]
  summaryKey: QueryKey | null
  detailsKey: QueryKey | null
}

async function sendTextWrite(client: RpcClient, vars: PrTextWriteVars): Promise<void> {
  const { provider, worktreeId, prNumber, prRepo, gitlabProject, text } = vars
  // Preserve delivery-unknown/cutover errors across settle helpers so `runHostMutation` runs `confirm` instead of rolling back.
  let lost: Error | null = null
  const trackedClient: UnvalidatedRpcRequestPort = {
    sendRequest: (method, params, options) =>
      client.sendRequest(method, params, options).catch((error: unknown) => {
        if (
          error instanceof Error &&
          (isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error))
        ) {
          lost = error
        }
        throw error
      })
  }
  const bodyEdit = { body: text, baseBody: vars.base, unconfirmedBodies: [...vars.sentBodies] }
  const outcome =
    provider === 'gitlab'
      ? await fetchUpdateGitLabMR(trackedClient, worktreeId, {
          iid: prNumber,
          updates: vars.field === 'title' ? { title: text } : bodyEdit,
          projectRef: gitlabProject
        })
      : vars.field === 'title'
        ? await fetchUpdatePRTitle(trackedClient, worktreeId, { prNumber, title: text, prRepo })
        : await fetchUpdatePRBody(trackedClient, worktreeId, {
            prNumber,
            updates: bodyEdit,
            prRepo
          })
  if ((outcome.ok || !outcome.bodyNotSent) && !vars.sentBodies.includes(text)) {
    vars.sentBodies.push(text)
  }
  if (!outcome.ok) {
    throw lost ?? new Error(outcome.error)
  }
}

// Writes the text into this PR's own entries only: a branch key whose PR changed meanwhile is left alone, and
// only the saved field is touched, so writes that settled meanwhile keep their results.
function writeText(queryClient: QueryClient, vars: PrTextWriteVars, text: string): void {
  const ours = (number: number) => number === vars.prNumber
  if (vars.field === 'title' && vars.summaryKey) {
    patchPrSummary(queryClient, vars.summaryKey, (pr) =>
      ours(pr.number) ? { ...pr, title: text } : pr
    )
  }
  if (vars.detailsKey) {
    patchPrDetails(queryClient, vars.detailsKey, (details) =>
      !ours(details.item.number)
        ? details
        : vars.field === 'title'
          ? { ...details, item: { ...details.item, title: text } }
          : { ...details, body: text }
    )
  }
}

// The host merges in what others wrote, so only a re-read shows what was saved.
const isMergedWrite = (vars: PrTextWriteVars): boolean => vars.field === 'body'
const mergedDetailsKeys = (vars: PrTextWriteVars): QueryKey[] =>
  isMergedWrite(vars) && vars.detailsKey ? [vars.detailsKey] : []

// A saved title is the whole change, but the host may merge a description; a refusal puts the old text back.
const prTextWrite = defineHostMutation({
  offline: 'draft',
  send: sendTextWrite,
  // Setting the same text again is harmless, so a lost reply is settled by sending it again.
  confirm: sendTextWrite,
  optimistic: {
    keys: (_hostId, vars: PrTextWriteVars) =>
      [vars.summaryKey, vars.detailsKey].filter((key): key is QueryKey => key !== null),
    // An editor opened during a merged write must start from the saved text, not from unsaved text.
    apply: (queryClient, _hostId, vars) => {
      if (!isMergedWrite(vars)) {
        writeText(queryClient, vars, vars.text)
      }
    },
    // A refusal puts back the text shown at Save, in this field only.
    revert: (queryClient, vars) => {
      if (!isMergedWrite(vars)) {
        writeText(queryClient, vars, vars.previous)
      }
      mergedDetailsKeys(vars).forEach(
        (queryKey) => void queryClient.invalidateQueries({ queryKey })
      )
    }
  },
  // A poll that started before the host applied the text may have landed the old one meanwhile.
  accept: (queryClient, _hostId, vars) => writeText(queryClient, vars, vars.text),
  invalidates: (_hostId, vars) => mergedDetailsKeys(vars)
})

// Title and description edits for one PR share an in-flight lock: both rewrite that PR.
export function useMobilePrTextAction(input: PrTextActionInput) {
  const t = useMobileTranslation()
  const {
    provider = 'github',
    hostId,
    client,
    connState,
    worktreeId,
    prNumber,
    prRepo,
    gitlabProject = null,
    queries
  } = input
  const [savingKeys, setSavingKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<string | { kind: 'disconnected' | 'updateFailed' } | null>(
    null
  )
  // A save still out for one PR must not lock another PR's editor.
  const inFlightRef = useRef<Set<string>>(new Set())
  const [ownership] = useState(createPrTextEditOwnership)
  // By edit, not by sheet: a reopened sheet goes on with the same edit.
  const [sentBodiesByEdit] = useState(() => new Map<string, string[]>())
  // A write that settles after the view moved to another PR must not show its error there.
  const identity =
    provider === 'gitlab'
      ? `gitlab:${prNumber}:${gitlabProject ? `${gitlabProject.host}/${gitlabProject.path}` : ''}`
      : `${prNumber}:${prRepo ? githubRepoIdentityKey(prRepo) : ''}`
  const identityRef = useRef(identity)
  useLayoutEffect(() => {
    identityRef.current = identity
  })
  const saving = savingKeys.has(identity)
  const { mutate, blockedOffline } = useHostMutation(prTextWrite, { hostId, client })
  const ready = client !== null && connState === 'connected' && !blockedOffline
  const keys = useMemo(() => prQueryKeys(queries), [queries])
  useRefusalExpiry(typeof error === 'object' && error?.kind === 'disconnected', ready, () =>
    setError(null)
  )

  const write = useCallback(
    async (
      field: PrTextField,
      draft: string,
      current: string,
      base: string,
      sentBodies: string[]
    ): Promise<boolean> => {
      const params =
        field === 'title'
          ? buildUpdatePRTitleParams(prNumber, draft, current)
          : buildUpdatePRBodyParams(prNumber, draft, current)
      if (!params) {
        return true
      }
      if (inFlightRef.current.has(identity)) {
        return false
      }
      // Offline Save must explain failure and leave the editor open rather than silently do nothing.
      if (!ready) {
        triggerError()
        setError({ kind: 'disconnected' })
        return false
      }
      inFlightRef.current.add(identity)
      setSavingKeys((prev) => new Set(prev).add(identity))
      setError(null)
      triggerSelection()
      const isCurrent = (): boolean => identityRef.current === identity
      try {
        await mutate({
          provider,
          worktreeId,
          prNumber,
          prRepo: prRepo ?? null,
          gitlabProject,
          field,
          text: 'title' in params ? params.title : params.body,
          previous: current,
          base,
          sentBodies,
          ...keys
        })
        return true
      } catch (err) {
        triggerError()
        if (isCurrent()) {
          setError(err instanceof Error ? err.message : { kind: 'updateFailed' })
        }
        return false
      } finally {
        inFlightRef.current.delete(identity)
        setSavingKeys((prev) => {
          if (!prev.has(identity)) {
            return prev
          }
          const next = new Set(prev)
          next.delete(identity)
          return next
        })
      }
    },
    [gitlabProject, identity, keys, mutate, prNumber, prRepo, provider, ready, worktreeId]
  )
  const save = useCallback(
    async (field: PrTextField, draft: string, current: string, base: string): Promise<boolean> => {
      const edit = JSON.stringify([worktreeId, identity, field, base])
      const sentBodies = sentBodiesByEdit.get(edit) ?? []
      sentBodiesByEdit.set(edit, sentBodies)
      const finished = await ownership.save(() => write(field, draft, current, base, sentBodies))
      if (finished) {
        sentBodiesByEdit.delete(edit)
      }
      return finished
    },
    [identity, ownership, sentBodiesByEdit, worktreeId, write]
  )

  return {
    ready,
    saving,
    error:
      typeof error === 'string' || error === null
        ? error
        : error.kind === 'disconnected'
          ? t('common.offline.nothingChanged', 'Can’t reach your computer. Nothing was changed.')
          : t('session.usePrTextAction.updateFailed', 'Failed to update pull request.'),
    // Opening or cancelling an editor starts a new edit, so an older Save cannot close it.
    clearError: useCallback(() => {
      ownership.touch()
      setError(null)
    }, [ownership]),
    touch: ownership.touch,
    save
  }
}
