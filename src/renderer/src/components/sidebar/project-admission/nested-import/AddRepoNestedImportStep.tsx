import { useId, useState, type Dispatch, type SetStateAction } from 'react'
import { CircleStop, Loader2 } from 'lucide-react'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NestedRepoChecklist } from '@/components/repo/NestedRepoChecklist'
import type {
  NestedRepoScanResult,
  ProjectGroupImportMode
} from '../../../../../../shared/project/groups/project-group-types'
import { NestedRepoScanLimitNotice } from '../../../repo/NestedRepoScanLimitNotice'
import { getRuntimePathBasename } from '../../../../../../shared/file-access/cross-platform-path'
import { useTranslate } from '@/i18n/use-translate'

type AddRepoNestedImportStepProps = {
  scan: NestedRepoScanResult
  groupName: string
  selectedPaths: Set<string>
  isAdding: boolean
  scanInProgress: boolean
  isSsh?: boolean
  onGroupNameChange: (value: string) => void
  onSelectedPathsChange: Dispatch<SetStateAction<Set<string>>>
  onImport: (mode: ProjectGroupImportMode) => void
  onOpenAsFolder: () => void
  onStopScan: () => void
}

export function AddRepoNestedImportStep({
  scan,
  groupName,
  selectedPaths,
  isAdding,
  scanInProgress,
  isSsh = false,
  onGroupNameChange,
  onSelectedPathsChange,
  onImport,
  onOpenAsFolder,
  onStopScan
}: AddRepoNestedImportStepProps): React.JSX.Element {
  const t = useTranslate()
  const folderName = getRuntimePathBasename(scan.selectedPath) || scan.selectedPath
  const groupNameInputId = useId()
  const groupInSidebarId = useId()
  const [groupSeparatelyInSidebar, setGroupSeparatelyInSidebar] = useState(false)
  const [pendingImportMode, setPendingImportMode] = useState<
    'folder' | ProjectGroupImportMode | null
  >(null)
  const noRepositoriesSelected = selectedPaths.size === 0
  const showOpenAsFolderSpinner = isAdding && pendingImportMode === 'folder'
  const showSeparateSpinner =
    isAdding && (pendingImportMode === 'separate' || pendingImportMode === 'group')
  const showProjectSpinner = isAdding && pendingImportMode === 'project'

  const [prevIsAdding, setPrevIsAdding] = useState(isAdding)
  if (prevIsAdding !== isAdding) {
    setPrevIsAdding(isAdding)
    if (!isAdding) {
      setPendingImportMode(null)
    }
  }

  const handleImport = (mode: ProjectGroupImportMode): void => {
    setPendingImportMode(mode)
    onImport(mode)
  }
  const handleOpenAsFolder = (): void => {
    setPendingImportMode('folder')
    onOpenAsFolder()
  }
  const isGitRoot = scan.selectedPathKind === 'git_repo'
  const foundSentence = isGitRoot
    ? t(
        'auto.components.sidebar.AddRepoNestedImportStep.foundNestedRepositories',
        'Found {{count}} nested repositories in {{path}}.',
        {
          count: scan.repos.length,
          path: scan.selectedPath,
          defaultValue_one: 'Found {{count}} nested repository in {{path}}.'
        }
      )
    : t(
        'auto.components.sidebar.AddRepoNestedImportStep.foundRepositories',
        'Found {{count}} repositories in {{path}}.',
        {
          count: scan.repos.length,
          path: scan.selectedPath,
          defaultValue_one: 'Found {{count}} repository in {{path}}.'
        }
      )

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {isGitRoot
            ? t(
                'auto.components.sidebar.AddRepoNestedImportStep.gitRootTitle',
                'Group these repositories?'
              )
            : t(
                'auto.components.sidebar.AddRepoNestedImportStep.8db50afe1a',
                'Import repositories from folder'
              )}
        </DialogTitle>
        <div className="flex min-w-0 items-center gap-1.5">
          {scanInProgress ? <AddRepoNestedImportStopButton onStopScan={onStopScan} /> : null}
          <DialogDescription className="min-w-0 truncate">
            {scanInProgress
              ? t(
                  'auto.components.sidebar.AddRepoNestedImportStep.24eda6c8b2',
                  'Scanning... {{value0}}',
                  { value0: foundSentence }
                )
              : foundSentence}
          </DialogDescription>
        </div>
      </DialogHeader>

      <div className="flex min-h-0 min-w-0 max-w-full flex-col gap-3 overflow-hidden pt-1">
        <NestedRepoChecklist
          scan={scan}
          selectedPaths={selectedPaths}
          onSelectedPathsChange={onSelectedPathsChange}
          disabled={isAdding || scanInProgress}
          className="flex-1"
        />
        {scanInProgress || scan.truncated || scan.timedOut || scan.stopped ? (
          <NestedRepoScanLimitNotice scan={scan} />
        ) : null}
        <div className="min-w-0 shrink-0 space-y-1">
          <p className="text-sm font-medium text-foreground">
            {t(
              'auto.components.sidebar.AddRepoNestedImportStep.multiRepoPromptTitle',
              'Create a Multi-Repo Project?'
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {isGitRoot
              ? t(
                  'auto.components.sidebar.AddRepoNestedImportStep.gitRootMultiRepoPromptDescription',
                  'Recommended when these repositories belong together. Orca creates one Git-rooted project with the root repository and selected nested repositories.'
                )
              : t(
                  'auto.components.sidebar.AddRepoNestedImportStep.multiRepoPromptDescription',
                  'Recommended when these repositories belong together. Orca creates one project with coordinated multi-repo worktrees and unified Source Control.'
                )}
          </p>
        </div>
        <div className="min-w-0 shrink-0 space-y-1">
          <div className="flex shrink-0 items-center gap-1">
            <Label htmlFor={groupNameInputId} className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.sidebar.AddRepoNestedImportStep.projectNameLabel',
                'Project name'
              )}
            </Label>
          </div>
          <Input
            id={groupNameInputId}
            aria-label={t(
              'auto.components.sidebar.AddRepoNestedImportStep.projectNameLabel',
              'Project name'
            )}
            value={groupName}
            onChange={(event) => onGroupNameChange(event.target.value)}
            disabled={isAdding || scanInProgress}
            className="h-9 min-w-0"
            placeholder={folderName}
          />
        </div>
        {noRepositoriesSelected ? (
          <p className="shrink-0 text-xs text-muted-foreground">
            {isGitRoot
              ? t(
                  'auto.components.sidebar.AddRepoNestedImportStep.gitRootNoSelectionHint',
                  'No nested repositories are selected. Add only the root repository as a single-repo project.'
                )
              : t(
                  'auto.components.sidebar.AddRepoNestedImportStep.6149d5203f',
                  'No repositories are selected. Open the parent folder instead to use editor, terminal, and search without Git features.'
                )}
          </p>
        ) : null}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id={groupInSidebarId}
              checked={groupSeparatelyInSidebar}
              onCheckedChange={(checked) => setGroupSeparatelyInSidebar(checked === true)}
              disabled={isAdding || scanInProgress || noRepositoriesSelected}
            />
            <Label htmlFor={groupInSidebarId}>
              <span className="cursor-pointer text-xs text-muted-foreground">
                {t(
                  'auto.components.sidebar.AddRepoNestedImportStep.groupSeparatelyInSidebar',
                  'Group in sidebar when importing separately'
                )}
              </span>
            </Label>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            {isGitRoot ? (
              <Button
                onClick={handleOpenAsFolder}
                disabled={isAdding || scanInProgress}
                variant={noRepositoriesSelected ? 'default' : 'secondary'}
              >
                {showOpenAsFolderSpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {t(
                  'auto.components.sidebar.AddRepoNestedImportStep.addRootRepoOnly',
                  'Add root repo only'
                )}
              </Button>
            ) : noRepositoriesSelected ? (
              <Button
                onClick={handleOpenAsFolder}
                disabled={isAdding || scanInProgress}
                variant="secondary"
              >
                {showOpenAsFolderSpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {t('auto.components.sidebar.AddRepoNestedImportStep.e52454b7f6', 'Open as Folder')}
              </Button>
            ) : null}
            <Button
              onClick={() => handleImport(groupSeparatelyInSidebar ? 'group' : 'separate')}
              disabled={isAdding || scanInProgress || noRepositoriesSelected}
              variant={isSsh ? 'default' : 'outline'}
            >
              {showSeparateSpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('auto.components.sidebar.AddRepoNestedImportStep.aa0247680d', 'Import separately')}
            </Button>
            {!isSsh ? (
              <Button
                onClick={() => handleImport('project')}
                disabled={isAdding || scanInProgress || noRepositoriesSelected}
              >
                {showProjectSpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {t(
                  'auto.components.sidebar.AddRepoNestedImportStep.createMultiRepoProject',
                  'Create Multi-Repo Project'
                )}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </>
  )
}

function AddRepoNestedImportStopButton({
  onStopScan
}: {
  onStopScan: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="group text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive focus-visible:ring-destructive/40"
          aria-label={t('auto.components.sidebar.AddRepoNestedImportStep.2f8298f3c3', 'Stop scan')}
          title={t('auto.components.sidebar.AddRepoNestedImportStep.a32bef9516', 'Stop scanning')}
          onClick={onStopScan}
        >
          <Loader2 className="size-3.5 animate-spin text-annotation-highlight group-hover:hidden group-focus-visible:hidden" />
          <CircleStop className="hidden size-3.5 group-hover:block group-focus-visible:block" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'auto.components.sidebar.AddRepoNestedImportStep.496f68cf8c',
          'Scanning repositories. Click to stop.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
