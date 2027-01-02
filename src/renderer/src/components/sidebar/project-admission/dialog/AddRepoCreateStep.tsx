import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React, { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, Folder, GitBranch, Loader2 } from 'lucide-react'
import { DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Collapse } from '@/components/ui/collapse'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/class-names'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  CreateProjectLocationField,
  CreateProjectParentBrowser
} from '../create/CreateProjectLocationField'
import { useEnclosingGitRepo } from '../create/use-enclosing-git-repo'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatCreateProjectParentSummary,
  joinCreateProjectPath,
  type GitAvailability
} from '../create/create-project-defaults'

const CREATE_PROJECT_NAME_PLACEHOLDER = 'project-name'

type CreateStepProps = {
  createName: string
  createParent: string
  createKind: 'git' | 'folder'
  linkedRepositoryNames?: string
  createError: string | null
  isCreating: boolean
  defaultParent?: string
  gitAvailability?: GitAvailability
  runtimeParentStatus?: 'idle' | 'checking' | 'failed'
  parentDefaultPending?: boolean
  manualParentEntry?: boolean
  runtimeEnvironmentId?: string | null
  /** No host resolved yet (its server is still coming up): never create on this computer. */
  submitDisabled?: boolean
  /** A WSL host's Windows drive refusal for the parent folder. */
  notice?: ReactNode
  onNameChange: (value: string) => void
  onParentChange: (value: string) => void
  onKindChange: (kind: 'git' | 'folder') => void
  onPickParent: () => void
  onCreate: () => void
}

export function CreateStep({
  createName,
  createParent,
  createKind,
  linkedRepositoryNames,
  createError,
  isCreating,
  defaultParent = '',
  gitAvailability = 'unknown',
  runtimeParentStatus = 'idle',
  parentDefaultPending = false,
  manualParentEntry = false,
  runtimeEnvironmentId,
  submitDisabled = false,
  notice,
  onNameChange,
  onParentChange,
  onKindChange,
  onPickParent,
  onCreate
}: CreateStepProps): React.JSX.Element {
  const t = useTranslate()
  const [browsingParent, setBrowsingParent] = useState(false)
  // Remote hosts need typed paths; expose Location so creation does not appear blocked.
  const [advancedOpen, setAdvancedOpen] = useState(manualParentEntry)
  const [attempted, setAttempted] = useSubmitAttempt()
  const nameError = useFieldError(attempted && !createName.trim())
  const isFolderKind = createKind === 'folder'
  const createsGitRepo = !isFolderKind && gitAvailability !== 'unavailable'
  const enclosingGitRepo = useEnclosingGitRepo(
    createsGitRepo && !submitDisabled && !parentDefaultPending ? createParent.trim() : '',
    runtimeEnvironmentId
  )

  // Unknown probe results must not block creation; folder projects never require Git.
  const canSubmit =
    (isFolderKind || (gitAvailability !== 'checking' && gitAvailability !== 'unavailable')) &&
    !parentDefaultPending &&
    !isCreating &&
    !submitDisabled
  const missingLocationLabel = t(
    'auto.components.sidebar.AddRepoCreateStep.3a13f6e88b',
    'location not selected'
  )
  const missingServerLocationLabel = t(
    'auto.components.sidebar.AddRepoCreateStep.6ed14c0281',
    'host folder not selected'
  )
  const isRemoteHost = Boolean(runtimeEnvironmentId)

  const summaryParent = useMemo(
    () =>
      formatCreateProjectParentSummary({
        parent: createParent,
        defaultParent,
        runtimeEnvironmentId,
        isRemoteHost,
        missingLocationLabel,
        missingServerLocationLabel
      }),
    [
      createParent,
      defaultParent,
      isRemoteHost,
      missingLocationLabel,
      missingServerLocationLabel,
      runtimeEnvironmentId
    ]
  )
  const targetPathPreview = useMemo(() => {
    const name = createName.trim() || CREATE_PROJECT_NAME_PLACEHOLDER
    return createParent.trim() ? joinCreateProjectPath(createParent, name) : ''
  }, [createName, createParent])
  const gitKindLabel = t('auto.components.sidebar.AddRepoCreateStep.11fd2a7db8', 'Git repository')
  const folderKindLabel = t('auto.components.sidebar.AddRepoCreateStep.folder', 'Folder')
  const kindLabel = isFolderKind ? folderKindLabel : gitKindLabel
  const showGitFallback = !isFolderKind && gitAvailability === 'unavailable'
  const showGitChecking = !isFolderKind && gitAvailability === 'checking'
  const showRuntimeMissingParent =
    runtimeEnvironmentId && !createParent.trim() && runtimeParentStatus !== 'checking'

  const submit = (): void => {
    setAttempted(true)
    if (!createParent.trim()) {
      setAdvancedOpen(true)
    } else if (createName.trim() && canSubmit) {
      onCreate()
    }
  }
  if (browsingParent && runtimeEnvironmentId) {
    return (
      <CreateProjectParentBrowser
        runtimeEnvironmentId={runtimeEnvironmentId}
        createParent={createParent}
        onParentChange={onParentChange}
        onClose={() => setBrowsingParent(false)}
      />
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.sidebar.AddRepoCreateStep.c7b9f94456', 'Create a new project')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.sidebar.AddRepoCreateStep.b100311784',
            'Name it and Orca will create a real project with sensible defaults.'
          )}
          {linkedRepositoryNames && (
            <span className="mt-1 block [overflow-wrap:anywhere]">
              {t('settings.project.members.repositoriesToLink', 'Repositories to link: {{names}}', {
                names: linkedRepositoryNames
              })}
            </span>
          )}
        </DialogDescription>
      </DialogHeader>

      {/* Grid children default to min-width:auto; min-w-0 prevents long paths widening the dialog despite row truncation. */}
      <div className="space-y-3.5 pt-1 min-w-0">
        <div className="space-y-1">
          <label
            htmlFor="create-project-name"
            className="text-[11px] font-medium text-muted-foreground block"
          >
            {t('auto.components.sidebar.AddRepoCreateStep.a8149a3a5a', 'Name')}
          </label>
          <Input
            id="create-project-name"
            {...nameError.props}
            value={createName}
            onChange={(e) => onNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeCompositionKeyDown(e)) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder={t('auto.components.sidebar.AddRepoCreateStep.0ae45b8238', 'my-project')}
            className="h-11 text-sm font-mono"
            disabled={isCreating}
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
          {nameError.hint}
        </div>
        <ToggleGroup
          type="single"
          variant="segmented-card"
          size="xs"
          value={createKind}
          disabled={isCreating || linkedRepositoryNames !== undefined}
          aria-label={t('auto.components.sidebar.AddRepoCreateStep.projectType', 'Project type')}
          onValueChange={(value) => {
            if (value === 'git' || value === 'folder') {
              onKindChange(value)
            }
          }}
        >
          <ToggleGroupItem value="git">
            <GitBranch className="size-3.5" />
            {gitKindLabel}
          </ToggleGroupItem>
          <ToggleGroupItem value="folder">
            <Folder className="size-3.5" />
            {folderKindLabel}
          </ToggleGroupItem>
        </ToggleGroup>
        <div className="min-w-0 rounded-md border border-border bg-muted/30">
          <button
            type="button"
            onClick={() => setAdvancedOpen((open) => !open)}
            aria-expanded={advancedOpen}
            className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-3 py-2.5 text-left transition-colors cursor-pointer hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-background/60 text-muted-foreground">
              {isFolderKind ? <Folder className="size-3.5" /> : <GitBranch className="size-3.5" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">
                {t(
                  'auto.components.sidebar.AddRepoCreateStep.685b5eefe1',
                  '{{kind}} in {{parent}}',
                  {
                    kind: kindLabel,
                    parent: summaryParent
                  }
                )}
              </p>
              {showGitChecking ? (
                <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" />
                  {t(
                    'auto.components.sidebar.AddRepoCreateStep.2a762f3b19',
                    'Checking Git on this host...'
                  )}
                </p>
              ) : showGitFallback ? (
                <p className="mt-0.5 text-[11px] text-destructive">
                  {t(
                    'auto.components.sidebar.AddRepoCreateStep.gitRequiredForGitRepo',
                    'Git is required for a Git repository. Choose Folder to create one without Git.'
                  )}
                </p>
              ) : showRuntimeMissingParent ? (
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {t(
                    'auto.components.sidebar.AddRepoCreateStep.c234df77f7',
                    'Choose or enter a host parent folder before creating.'
                  )}
                </p>
              ) : targetPathPreview ? (
                <p
                  className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
                  title={targetPathPreview}
                >
                  {targetPathPreview}
                </p>
              ) : null}
            </div>
            <ChevronDown
              className={cn(
                'size-4 shrink-0 self-center text-muted-foreground transition-transform motion-reduce:transition-none',
                advancedOpen && 'rotate-180'
              )}
            />
          </button>

          <Collapse open={advancedOpen}>
            <div className="space-y-3 border-t border-border px-3 py-3">
              {/* The local picker returns client paths; runtime servers browse host paths via RPC. */}
              <CreateProjectLocationField
                attempted={attempted}
                createParent={createParent}
                isCreating={isCreating}
                manualParentEntry={manualParentEntry}
                runtimeEnvironmentId={runtimeEnvironmentId}
                onParentChange={onParentChange}
                onPickParent={onPickParent}
                onBrowseServer={() => setBrowsingParent(true)}
              />

              {targetPathPreview && (
                <p className="min-w-0 break-all rounded-md border border-border bg-background/40 px-2.5 py-2 font-mono text-[11px] text-muted-foreground">
                  {targetPathPreview}
                </p>
              )}
            </div>
          </Collapse>
        </div>

        {enclosingGitRepo && (
          <p className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]" role="status">
            {t(
              'auto.components.sidebar.AddRepoCreateStep.insideGitRepo',
              'This location is in the Git repository {{repo}}. The project will be a separate repository nested inside it. Choose Folder to create one without its own repository.',
              { repo: enclosingGitRepo }
            )}
          </p>
        )}
        {notice}
        {createError && (
          <p className="text-[11px] text-destructive [overflow-wrap:anywhere]" role="alert">
            {createError}
          </p>
        )}

        <Button onClick={submit} disabled={!canSubmit} size="lg" className="w-full">
          {isCreating
            ? t('auto.components.sidebar.AddRepoCreateStep.85085d74d2', 'Creating…')
            : t('auto.components.sidebar.AddRepoCreateStep.45b7c26034', 'Create project')}
        </Button>
      </div>
    </>
  )
}
