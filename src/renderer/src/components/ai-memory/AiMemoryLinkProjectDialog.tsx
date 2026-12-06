import { useState } from 'react'
import { Link2, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type {
  AiMemoryLinkedRepoView,
  AiMemoryRemoteProject
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createAiMemoryProject, linkAiMemoryRepo } from '@/runtime/ai-memory/ai-memory-client'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

type AiMemoryLinkProjectDialogProps = {
  target: RuntimeClientTarget
  open: boolean
  onOpenChange: (open: boolean) => void
  repos: AiMemoryLinkedRepoView[]
  projects: AiMemoryRemoteProject[]
  defaultWorkspace: string
  initialRepoId?: string | null
  initialRemoteProject?: { workspace: string; project: string } | null
  onLinked: (linked?: {
    workspace: string
    project: string
    repoId: string
    label: string
  }) => Promise<void> | void
}

function slugifyRepoName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function formatRepoDisplayLabel(repo: AiMemoryLinkedRepoView): string {
  return repo.projectGroupName ? `${repo.projectGroupName} / ${repo.repoName}` : repo.repoName
}

function getRepoFolderSlug(repoPath: string): string {
  const parts = repoPath
    .trim()
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
  return slugifyRepoName(parts.at(-1) ?? '')
}

function findMatchingRepoForProject(
  repos: AiMemoryLinkedRepoView[],
  projectName: string
): AiMemoryLinkedRepoView | undefined {
  const normalized = slugifyRepoName(projectName)
  return (
    repos.find((repo) => getRepoFolderSlug(repo.repoPath) === normalized) ??
    repos.find((repo) => normalized.endsWith(`-${getRepoFolderSlug(repo.repoPath)}`))
  )
}

function AiMemoryLinkProjectForm({
  target,
  repos,
  projects,
  defaultWorkspace,
  initialRepoId,
  initialRemoteProject,
  onClose,
  onLinked
}: Omit<AiMemoryLinkProjectDialogProps, 'open' | 'onOpenChange'> & {
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const initialRepo =
    repos.find((repo) => repo.repoId === initialRepoId) ??
    (initialRemoteProject
      ? findMatchingRepoForProject(repos, initialRemoteProject.project)
      : undefined) ??
    repos.find((repo) => !repo.link) ??
    repos[0]
  const initialExisting =
    projects.length > 0
      ? (projects.find(
          (p) =>
            initialRemoteProject &&
            p.workspace === initialRemoteProject.workspace &&
            p.project === initialRemoteProject.project
        ) ??
        projects.find(
          (p) =>
            p.workspace === initialRepo?.link?.workspace && p.project === initialRepo?.link?.project
        ) ??
        projects.find(
          (p) =>
            initialRepo &&
            (slugifyRepoName(p.project) === slugifyRepoName(initialRepo.repoName) ||
              slugifyRepoName(p.project).endsWith(`-${slugifyRepoName(initialRepo.repoName)}`))
        ) ??
        projects[0])
      : undefined

  const [selectedRepoId, setSelectedRepoId] = useState(initialRepo?.repoId ?? '')
  const [mode, setMode] = useState<'existing' | 'new'>(projects.length > 0 ? 'existing' : 'new')
  const [selectedRemoteKey, setSelectedRemoteKey] = useState(
    initialExisting ? `${initialExisting.workspace}/${initialExisting.project}` : ''
  )
  const [newWorkspace, setNewWorkspace] = useState(defaultWorkspace || 'default')
  const [newProject, setNewProject] = useState(
    initialRepo ? slugifyRepoName(initialRepo.repoName) : ''
  )
  const [writeMarkerFile, setWriteMarkerFile] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  const selectedRepo = repos.find((repo) => repo.repoId === selectedRepoId) ?? null

  const handleSubmit = async (): Promise<void> => {
    if (!selectedRepo) {
      return
    }
    setSubmitting(true)
    try {
      let workspace = newWorkspace.trim() || defaultWorkspace || 'default'
      let project = newProject.trim()
      if (mode === 'existing') {
        const match = projects.find((p) => `${p.workspace}/${p.project}` === selectedRemoteKey)
        if (!match) {
          toast.error(
            t('aiMemory.linkDialog.selectProjectError', 'Select an existing memory project.')
          )
          setSubmitting(false)
          return
        }
        workspace = match.workspace
        project = match.project
      } else {
        if (!project) {
          toast.error(t('aiMemory.linkDialog.projectNameRequired', 'Enter a project name.'))
          setSubmitting(false)
          return
        }
        await createAiMemoryProject(target, {
          workspace,
          project,
          repoPath: selectedRepo.repoPath
        })
      }

      await linkAiMemoryRepo(target, {
        repoId: selectedRepo.repoId,
        repoPath: selectedRepo.repoPath,
        repoName: selectedRepo.repoName,
        workspace,
        project,
        writeMarkerFile
      })
      toast.success(
        t('aiMemory.linkDialog.linkedToast', 'Linked {{repo}} to {{project}}.', {
          repo: formatRepoDisplayLabel(selectedRepo),
          project: `${workspace}/${project}`
        })
      )
      await onLinked({
        workspace,
        project,
        repoId: selectedRepo.repoId,
        label: formatRepoDisplayLabel(selectedRepo)
      })
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
    setSubmitting(false)
  }

  return (
    <>
      <div className="space-y-4 py-2">
        <div className="space-y-1.5">
          <Label htmlFor="ai-memory-link-repo">
            {t('aiMemory.linkDialog.orcaProject', 'Orca project')}
          </Label>
          <select
            id="ai-memory-link-repo"
            value={selectedRepoId}
            onChange={(event) => {
              const nextId = event.target.value
              setSelectedRepoId(nextId)
              const found = repos.find((r) => r.repoId === nextId)
              if (found && mode === 'new') {
                setNewProject(slugifyRepoName(found.repoName))
              }
            }}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {repos.map((repo) => (
              <option key={repo.repoId} value={repo.repoId}>
                {formatRepoDisplayLabel(repo)} ({repo.repoPath})
              </option>
            ))}
          </select>
        </div>

        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={mode === 'existing' ? 'secondary' : 'ghost'}
            onClick={() => setMode('existing')}
            disabled={projects.length === 0}
          >
            <Link2 className="mr-1.5 size-3.5" />
            {t('aiMemory.linkDialog.existingProject', 'Existing memory project')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === 'new' ? 'secondary' : 'ghost'}
            onClick={() => setMode('new')}
          >
            <Plus className="mr-1.5 size-3.5" />
            {t('aiMemory.linkDialog.newProject', 'Create new project')}
          </Button>
        </div>

        {mode === 'existing' ? (
          <div className="space-y-1.5">
            <Label htmlFor="ai-memory-existing-project">
              {t('aiMemory.linkDialog.memoryProject', 'Memory project')}
            </Label>
            <select
              id="ai-memory-existing-project"
              value={selectedRemoteKey}
              onChange={(event) => setSelectedRemoteKey(event.target.value)}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {projects.map((proj) => {
                const key = `${proj.workspace}/${proj.project}`
                const label =
                  typeof proj.pageCount === 'number'
                    ? t('aiMemory.linkDialog.projectWithCount', '{{project}} ({{count}} pages)', {
                        project: key,
                        count: proj.pageCount
                      })
                    : key
                return (
                  <option key={key} value={key}>
                    {label}
                  </option>
                )
              })}
            </select>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ai-memory-new-workspace">
                {t('aiMemory.linkDialog.workspace', 'Workspace')}
              </Label>
              <Input
                id="ai-memory-new-workspace"
                value={newWorkspace}
                onChange={(event) => setNewWorkspace(event.target.value)}
                placeholder={t('aiMemory.linkDialog.workspacePlaceholder', 'Workspace name')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ai-memory-new-project">
                {t('aiMemory.linkDialog.projectName', 'Project name')}
              </Label>
              <Input
                id="ai-memory-new-project"
                value={newProject}
                onChange={(event) => setNewProject(event.target.value)}
                placeholder={t('aiMemory.linkDialog.projectPlaceholder', 'Project slug')}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2.5">
          <div className="space-y-0.5 pr-3">
            <div className="text-xs font-medium text-foreground">
              {t('aiMemory.linkDialog.writeMarkerTitle', 'Write .ai-memory.toml marker')}
            </div>
            <div className="text-2xs text-muted-foreground">
              {t(
                'aiMemory.linkDialog.writeMarkerDesc',
                'Saves workspace and project scope in the repository root so CLI agents auto-detect it.'
              )}
            </div>
          </div>
          <Switch checked={writeMarkerFile} onCheckedChange={setWriteMarkerFile} />
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={submitting || !selectedRepo}
        >
          {submitting ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
          {t('aiMemory.linkDialog.confirm', 'Link project')}
        </Button>
      </DialogFooter>
    </>
  )
}

export function AiMemoryLinkProjectDialog({
  target,
  open,
  onOpenChange,
  repos,
  projects,
  defaultWorkspace,
  initialRepoId,
  initialRemoteProject,
  onLinked
}: AiMemoryLinkProjectDialogProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <Link2 className="size-4" />
              {t('aiMemory.linkDialog.title', 'Link project to AI Memory')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'aiMemory.linkDialog.description',
              'Connect an Orca repository or folder workspace to an existing memory project or initialize a new one.'
            )}
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <AiMemoryLinkProjectForm
            key={`${initialRepoId ?? 'default'}:${initialRemoteProject?.workspace ?? ''}:${initialRemoteProject?.project ?? ''}`}
            target={target}
            repos={repos}
            projects={projects}
            defaultWorkspace={defaultWorkspace}
            initialRepoId={initialRepoId}
            initialRemoteProject={initialRemoteProject}
            onClose={() => onOpenChange(false)}
            onLinked={onLinked}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
