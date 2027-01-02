import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import {
  listRuntimeGitBranches,
  searchRuntimeRemoteBranches,
  switchRuntimeGitBranch,
  branchSwitchExistingBranch
} from '@/runtime/source-control/git/runtime-git-branch-client'
import type {
  RuntimeGitLocalBranches,
  RuntimeRepoSearchRefs
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { branchPickerRows, indexLocalBranchRows, type BranchPickerRow } from './branch-picker-rows'
import { branchPickerReadError } from './branch-picker-read-error'

const EMPTY_LOCAL: RuntimeGitLocalBranches = { current: null, branches: [] }
export type BranchPickerOptions = {
  branch: string
  context: RuntimeGitContext
  repoId: string
  hostLabel: string
  /** Names the workspace in a result that arrives after the user moved on. */
  workspaceLabel: string
  blocker: string | null
  /** The blocker holds back switching, but not creating a branch. */
  dirtyOnlyBlocker?: boolean
  onSwitched: (warning?: string) => void
  /** Every open change, including the picker closing itself after a switch. */
  onOpenChange?: (open: boolean) => void
}
/** The remote branches found for exactly this query; both are null until the lookup has ended. */
function useRemoteBranchSearch(
  open: boolean,
  query: string,
  repoId: string,
  route: RuntimeGitContext
) {
  const [remote, setRemote] = useState<{ query: string; page: RuntimeRepoSearchRefs } | null>(null)
  const [discoveryError, setDiscoveryError] = useState<{ query: string; message: string } | null>(
    null
  )
  useEffect(() => {
    if (!open) {
      setRemote(null)
      return
    }
    let stale = false
    setDiscoveryError(null)
    const timer = setTimeout(() => {
      void searchRuntimeRemoteBranches(route, repoId, query)
        .then((page) => {
          if (!stale) {
            setRemote({ query, page })
          }
        })
        .catch((err: unknown) => {
          if (!stale) {
            setDiscoveryError({
              query,
              message: branchPickerReadError(
                err,
                translate(
                  'sourceControl.branchPicker.discoveryFailed',
                  "Orca couldn't find remote branches. You can still switch local branches or create a branch."
                )
              )
            })
          }
        })
    }, 200)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [open, query, repoId, route])
  return {
    currentRemote: remote?.query === query ? remote.page : null,
    currentDiscoveryError: discoveryError?.query === query ? discoveryError.message : null
  }
}

export function useBranchPicker(options: BranchPickerOptions) {
  const [open, updateOpen] = useState(false)
  const [openedAt, setOpenedAt] = useState(0)
  const onOpenChangeRef = useRef(options.onOpenChange)
  useEffect(() => {
    onOpenChangeRef.current = options.onOpenChange
  }, [options.onOpenChange])
  const setOpen = useCallback((next: boolean) => {
    if (next) {
      setOpenedAt(Date.now())
    }
    updateOpen(next)
    onOpenChangeRef.current?.(next)
  }, [])
  const [query, setQuery] = useState('')
  // No branch name can hold a space, so typed words stand for the dashed name.
  const branchQuery = query.trim().replace(/ +/g, '-')
  const [local, setLocal] = useState(EMPTY_LOCAL)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const queuedName = useRef<string | null>(null)
  const generation = useRef(0)
  const { branch, context, repoId } = options
  const { target, worktreeId, worktreePath } = context
  const route = useMemo(
    () => ({ target, worktreeId, worktreePath }),
    [target, worktreeId, worktreePath]
  )
  useEffect(() => {
    if (open) {
      setQuery('')
    }
  }, [open, route])
  useEffect(() => {
    // A changed checkout invalidates the previous list even if the new read fails.
    setLocal(EMPTY_LOCAL)
    if (!open) {
      return
    }
    let stale = false
    setError(null)
    void listRuntimeGitBranches(route)
      .then((result) => {
        if (!stale) {
          setLocal(result)
        }
      })
      .catch((err: unknown) => {
        if (!stale) {
          setError(
            branchPickerReadError(
              err,
              translate(
                'sourceControl.branchPicker.listFailed',
                "Orca couldn't list local branches. Try reopening the picker."
              )
            )
          )
        }
      })
    return () => {
      stale = true
    }
  }, [branch, open, route])
  useEffect(
    () => () => {
      generation.current += 1
    },
    [context.worktreeId, context.target]
  )
  const localRows = useMemo(
    () => (open ? indexLocalBranchRows(local, context.worktreePath) : []),
    [open, local, context.worktreePath]
  )
  const localNames = useMemo(() => new Set(local.branches), [local])
  const { currentRemote, currentDiscoveryError } = useRemoteBranchSearch(
    open,
    branchQuery,
    repoId,
    route
  )
  const localSettled = local !== EMPTY_LOCAL || error !== null
  const settled = localSettled && (currentRemote !== null || currentDiscoveryError !== null)
  const rows = useMemo(
    () => branchPickerRows(localRows, localNames, currentRemote, branchQuery, settled),
    [localRows, localNames, currentRemote, branchQuery, settled]
  )
  const { onSwitched, hostLabel, workspaceLabel, blocker, dirtyOnlyBlocker } = options
  const isBlocked = useCallback(
    (row: BranchPickerRow) => blocker !== null && !(dirtyOnlyBlocker && row.target.kind === 'new'),
    [blocker, dirtyOnlyBlocker]
  )
  const selectRef = useRef<(row: BranchPickerRow) => Promise<void>>(async () => {})
  const select = useCallback(
    async (row: BranchPickerRow) => {
      if (row.current || inFlight.current) {
        return
      }
      queuedName.current = row.searching ? row.target.name : null
      if (row.searching) {
        return
      }
      inFlight.current = true
      const ownGeneration = generation.current
      setPending(true)
      try {
        const result = await switchRuntimeGitBranch(route, row.target, hostLabel)
        onSwitched(result.warning)
        if (generation.current === ownGeneration) {
          setOpen(false)
        }
      } catch (failure) {
        // Report a failure even after the user left; only the recovery needs this picker.
        const here = generation.current === ownGeneration
        if (here) {
          setOpen(false)
        }
        const existingBranch = here ? branchSwitchExistingBranch(failure) : null
        toast.error(
          here
            ? translate('sourceControl.branchPicker.switchFailedTitle', "Couldn't switch branches")
            : translate(
                'sourceControl.branchPicker.switchFailedIn',
                "Couldn't switch branches in {{workspace}}",
                { workspace: workspaceLabel }
              ),
          {
            description:
              failure instanceof Error
                ? hostRpcErrorText(failure)
                : translate(
                    'sourceControl.branchPicker.switchFailed',
                    "Orca couldn't switch branches. Try again."
                  ),
            // Matches the landed warning so the reason and its recovery stay readable.
            duration: 15000,
            action: existingBranch
              ? {
                  label: translate('sourceControl.branchPicker.recover', 'Switch to {{branch}}', {
                    branch: existingBranch
                  }),
                  onClick: () => {
                    // A toast outlives the picker; never switch a workspace the user has left.
                    if (generation.current === ownGeneration) {
                      void selectRef.current({
                        target: { kind: 'local', name: existingBranch },
                        label: existingBranch
                      })
                    }
                  }
                }
              : undefined
          }
        )
      }
      inFlight.current = false
      if (generation.current === ownGeneration) {
        setPending(false)
      }
    },
    [route, hostLabel, workspaceLabel, onSwitched, setOpen]
  )
  useEffect(() => {
    selectRef.current = select
  }, [select])
  useEffect(() => {
    if (queuedName.current === null) {
      return
    }
    const current = open && queuedName.current === branchQuery
    if (current && !settled) {
      return
    }
    queuedName.current = null
    const exact = rows.filter((row) => row.exact)
    // A failed lookup, or the name on two remotes, leaves the choice to the user.
    if (current && currentRemote && exact.length === 1 && !isBlocked(exact[0])) {
      void select(exact[0])
    }
  }, [open, branchQuery, settled, currentRemote, rows, isBlocked, select])
  return {
    open,
    openedAt,
    setOpen,
    query,
    branchQuery,
    setQuery,
    rows,
    error,
    discoveryError: currentDiscoveryError,
    pending,
    isBlocked,
    select
  }
}
