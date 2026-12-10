import React, { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Plus } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { createHostScopedRepoOf } from '../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import {
  canCreateInCollections,
  canJoinCollections,
  hostOptionFor
} from '@/store/collections/collection-host'
import { assignCollectionMembership } from '../../../../shared/collections'
import type { Collection } from '../../../../shared/collection-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { runThenSettle } from './run-then-settle'

type AddCollectionDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** When set, adds to this existing collection instead of creating one. */
  collection?: Collection | null
}

type RepoGroup = { repo: Repo; worktrees: Worktree[] }

// Why: a module-level read keeps React Compiler from seeing the store hook used as a value.
const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

/** Branch/folder seed for worktrees started from the collection dialog. */
function collectionWorktreeName(collectionName: string): string {
  // Why: git refs reject '..', '.lock' endings, and leading/trailing dots.
  const slug = collectionName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .slice(0, 40)
    .replace(/(\.lock)+$/, '')
    .replace(/^[.-]+|[.-]+$/g, '')
  return slug || 'workstream'
}

function toggleId(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(current)
  if (!next.delete(id)) {
    next.add(id)
  }
  return next
}

export function AddCollectionDialog({
  open,
  onOpenChange,
  collection = null
}: AddCollectionDialogProps): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStore((s) => s.repos)
  const repoMap = useRepoMap()
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const createCollection = useAppStore((s) => s.createCollection)
  const createWorktree = useAppStore((s) => s.createWorktree)
  const collectionsHostId = useAppStore((s) => s.collectionsHostId)
  const updateWorktreeMeta = useAppStore((s) => s.updateWorktreeMeta)
  const [name, setName] = useState('')
  const [selectedWorktreeIds, setSelectedWorktreeIds] = useState<ReadonlySet<string>>(new Set())
  // Keyed by host-qualified repo identity: one repo id can be registered on two hosts.
  const [newWorktreeRepoIds, setNewWorktreeRepoIds] = useState<ReadonlySet<string>>(new Set())
  const [submitting, setSubmitting] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  const mountedRef = useRef(true)

  // Why: reseed per open without an Effect so the first frame is already clean.
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setName('')
      setSelectedWorktreeIds(new Set())
      setNewWorktreeRepoIds(new Set())
      setSubmitting(false)
    }
  }

  const handleDialogContentRef = useCallback((node: HTMLDivElement | null): void => {
    mountedRef.current = node !== null
  }, [])

  const handleOpenChange = useCallback(
    (next: boolean) => {
      // Why: closing mid-submit re-arms the form while the first batch is still filing.
      if (!next && submitting) {
        return
      }
      onOpenChange(next)
    },
    [submitting, onOpenChange]
  )

  // Why: list every repo on the collections' host; empty and main-only repos are the ones you
  // start a fresh worktree in. Same-id registrations on two hosts list only their own worktrees.
  const repoGroups: RepoGroup[] = useMemo(() => {
    const repoOf = createHostScopedRepoOf(repos, repoMap)
    const ownerState = getAppStoreState()
    return repos
      .filter((repo) => canCreateInCollections(collectionsHostId, repo))
      .map((repo) => ({
        repo,
        worktrees: (worktreesByRepo?.[repo.id] ?? []).filter(
          (worktree) =>
            repoOf(worktree) === repo &&
            !worktree.isArchived &&
            !(collection && worktree.collectionIds?.includes(collection.id)) &&
            canJoinCollections(ownerState, collectionsHostId, worktree)
        )
      }))
  }, [repos, repoMap, worktreesByRepo, collection, collectionsHostId])

  const trimmedName = name.trim()
  const isAddMode = collection !== null
  const selectionCount = selectedWorktreeIds.size + newWorktreeRepoIds.size
  const canSubmit = !submitting && (isAddMode ? selectionCount > 0 : trimmedName.length > 0)

  const fileWorktree = useCallback(
    async (worktree: Pick<Worktree, 'id' | 'hostId' | 'displayName'>, collectionIds: string[]) => {
      // Why: IDs repeat across hosts, and a failed write resolves { ok: false } rather than throwing.
      const result = await updateWorktreeMeta(
        worktree.id,
        { collectionIds },
        hostOptionFor(worktree)
      ).catch((error: unknown) => ({ ok: false as const, error: String(error) }))
      if (!result.ok) {
        // Why: keep filing the rest of the batch; per-worktree toasts show what failed.
        console.error('Failed to add worktree to collection:', result.error)
        toast.error(
          translate(
            'auto.components.sidebar.AddCollectionDialog.addWorktreeFailed',
            'Could not add {{value0}} to the collection',
            { value0: worktree.displayName }
          )
        )
      }
    },
    [updateWorktreeMeta]
  )

  const fileMembership = useCallback(
    async (collectionId: string, collectionName: string) => {
      const newWorktreeRepos = repoGroups
        .map((group) => group.repo)
        .filter((repo) => newWorktreeRepoIds.has(getRepoHostIdentity(repo)))
      for (const repo of newWorktreeRepos) {
        const executionHostId = getRepoExecutionHostId(repo)
        let created: Awaited<ReturnType<typeof createWorktree>>
        try {
          // Why: name the repo's host, as twin registrations leave the owner ambiguous otherwise.
          created = await createWorktree(
            repo.id,
            collectionWorktreeName(collectionName),
            undefined,
            'inherit',
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { executionHostId }
          )
        } catch (error) {
          console.error('Failed to create worktree for collection:', error)
          toast.error(
            translate(
              'auto.components.sidebar.AddCollectionDialog.createWorktreeFailed',
              'Could not create a worktree in {{value0}}',
              { value0: repo.displayName }
            )
          )
          continue
        }
        // Why: the result row carries the server's own hostId; the stored copy has this client's.
        const stored = useAppStore
          .getState()
          .getKnownWorktreeById(created.worktree.id, executionHostId)
        await fileWorktree(stored ?? { ...created.worktree, hostId: executionHostId }, [
          collectionId
        ])
      }
      const selected = repoGroups
        .flatMap((group) => group.worktrees)
        .filter((worktree) => selectedWorktreeIds.has(getWorktreeHostIdentity(worktree)))
      for (const worktree of selected) {
        // Why: build on the latest stored membership, not the one captured when the dialog opened.
        const latest =
          useAppStore.getState().getKnownWorktreeById(worktree.id, worktree.hostId) ?? worktree
        await fileWorktree(
          worktree,
          assignCollectionMembership(latest.collectionIds, collectionId, {
            exclusive: !worktree.isMainWorktree
          })
        )
      }
    },
    [newWorktreeRepoIds, createWorktree, fileWorktree, repoGroups, selectedWorktreeIds]
  )

  const handleSubmit = useCallback(
    async (event?: React.FormEvent<HTMLFormElement>) => {
      event?.preventDefault()
      if (!canSubmit) {
        return
      }
      setSubmitting(true)
      await runThenSettle(
        async () => {
          if (isAddMode && collection) {
            await fileMembership(collection.id, collection.name)
          } else {
            const created = await createCollection(trimmedName)
            if (!created) {
              // Why: null means transport failure; closing would swallow it silently.
              toast.error(
                translate(
                  'auto.components.sidebar.AddCollectionDialog.createFailed',
                  'Could not create the collection'
                )
              )
              return
            }
            await fileMembership(created.id, created.name)
          }
          if (mountedRef.current) {
            onOpenChange(false)
          }
        },
        () => {
          if (mountedRef.current) {
            setSubmitting(false)
          }
        }
      )
    },
    [canSubmit, isAddMode, collection, fileMembership, createCollection, trimmedName, onOpenChange]
  )

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        ref={handleDialogContentRef}
        // Why: long unbreakable names would blow the grid past max-width (as AddRepoDialogChrome).
        className="min-w-0 max-w-md overflow-hidden sm:max-w-md [&>*]:min-w-0"
      >
        <DialogHeader>
          <DialogTitle>
            {isAddMode
              ? t(
                  'auto.components.sidebar.AddCollectionDialog.addTitle',
                  'Add worktrees to “{{value0}}”',
                  { value0: collection?.name ?? '' }
                )
              : t('auto.components.sidebar.AddCollectionDialog.title', 'Add Collection')}
          </DialogTitle>
          <DialogDescription>
            {isAddMode
              ? t(
                  'auto.components.sidebar.AddCollectionDialog.addDescription',
                  'Start new worktrees or pick existing ones.'
                )
              : t(
                  'auto.components.sidebar.AddCollectionDialog.description',
                  'Pick the projects this workstream spans — start a fresh worktree in each, or pick existing ones.'
                )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {!isAddMode ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t('auto.components.sidebar.AddCollectionDialog.nameLabel', 'Name')}
              </p>
              <Input
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t(
                  'auto.components.sidebar.AddCollectionDialog.namePlaceholder',
                  'Collection name'
                )}
              />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t('auto.components.sidebar.AddCollectionDialog.projectsLabel', 'Projects')}
            </p>
            <div className="scrollbar-sleek max-h-80 overflow-y-auto overflow-x-hidden rounded-md border border-input bg-background">
              {repoGroups.length === 0 ? (
                <div className="px-3 py-3 text-xs text-muted-foreground">
                  {t(
                    'auto.components.sidebar.AddCollectionDialog.noProjects',
                    'No projects yet — add one first.'
                  )}
                </div>
              ) : (
                repoGroups.map((group, index) => (
                  <div
                    key={getRepoHostIdentity(group.repo)}
                    className={index > 0 ? 'border-t border-border/70' : undefined}
                  >
                    <div className="flex h-8 items-center gap-2 px-3">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: group.repo.badgeColor }}
                      />
                      <span className="min-w-0 truncate text-[13px] font-semibold">
                        {group.repo.displayName}
                      </span>
                    </div>
                    <label className="flex h-8 cursor-pointer items-center gap-2.5 pl-8 pr-3 transition-colors hover:bg-accent/50">
                      <Checkbox
                        checked={newWorktreeRepoIds.has(getRepoHostIdentity(group.repo))}
                        onCheckedChange={() =>
                          setNewWorktreeRepoIds((current) =>
                            toggleId(current, getRepoHostIdentity(group.repo))
                          )
                        }
                      />
                      <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                        <Plus className="size-3.5" />
                        {t(
                          'auto.components.sidebar.AddCollectionDialog.newWorktree',
                          'New worktree'
                        )}
                      </span>
                    </label>
                    {group.worktrees.map((worktree) => (
                      <label
                        key={getWorktreeHostIdentity(worktree)}
                        className="flex h-8 cursor-pointer items-center gap-2.5 pl-8 pr-3 transition-colors hover:bg-accent/50"
                      >
                        <Checkbox
                          checked={selectedWorktreeIds.has(getWorktreeHostIdentity(worktree))}
                          onCheckedChange={() =>
                            setSelectedWorktreeIds((current) =>
                              toggleId(current, getWorktreeHostIdentity(worktree))
                            )
                          }
                        />
                        <span className="min-w-0 truncate text-[13px]">{worktree.displayName}</span>
                        {worktree.isMainWorktree ? (
                          <span className="shrink-0 rounded border border-border/80 px-1 text-[10px] leading-4 text-muted-foreground">
                            {t(
                              'auto.components.sidebar.AddCollectionDialog.primaryBadge',
                              'primary'
                            )}
                          </span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              {t('auto.components.sidebar.AddCollectionDialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitting && newWorktreeRepoIds.size > 0
                ? t('auto.components.sidebar.AddCollectionDialog.creating', 'Creating worktrees…')
                : isAddMode
                  ? t('auto.components.sidebar.AddCollectionDialog.add', 'Add')
                  : t('auto.components.sidebar.AddCollectionDialog.create', 'Create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
