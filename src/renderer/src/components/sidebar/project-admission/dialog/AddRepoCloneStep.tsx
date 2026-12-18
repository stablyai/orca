import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React, { useId, useState } from 'react'
import { Folder } from 'lucide-react'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { RemoteFileBrowser } from '../../host-path-browser/RemoteFileBrowser'
import type { CloneFolderOverride } from '../clone-folder/use-clone-folder-override'
import { CloneFolderNameField } from '../clone-folder/CloneFolderNameField'
import { GitHubRepoPicker } from '../github-repos/GitHubRepoPicker'

type CloneStepProps = {
  cloneUrl: string
  cloneDestination: string
  cloneError: string | null
  cloneFolder?: CloneFolderOverride | null
  cloneProgress: { phase: string; percent: number } | null
  isCloning: boolean
  disableDestinationPicker?: boolean
  runtimeEnvironmentId?: string | null
  cloneTargetLabel?: string | null
  /** No host resolved yet (its server is still coming up): never clone onto this computer. */
  submitDisabled?: boolean
  onUrlChange: (value: string) => void
  onDestChange: (value: string) => void
  onFolderNameChange?: (value: string) => void
  onPickDestination: () => void
  onClone: () => void
}

export function CloneStep({
  cloneUrl,
  cloneDestination,
  cloneError,
  cloneFolder,
  cloneProgress,
  isCloning,
  disableDestinationPicker = false,
  runtimeEnvironmentId,
  cloneTargetLabel,
  onUrlChange,
  onDestChange,
  onFolderNameChange,
  onPickDestination,
  onClone,
  submitDisabled = false
}: CloneStepProps): React.JSX.Element {
  const t = useTranslate()
  const urlFieldId = useId()
  const destinationFieldId = useId()
  const [browsingDestination, setBrowsingDestination] = useState(false)
  // A prefilled URL keeps focus on the URL field; otherwise start in the GitHub search.
  const [focusUrlField] = useState(() => cloneUrl.trim().length > 0)
  const canBrowseRemoteDestination = Boolean(runtimeEnvironmentId)
  const [attempted, setAttempted] = useSubmitAttempt()
  const urlError = useFieldError(attempted && !cloneUrl.trim())
  const destError = useFieldError(attempted && !cloneDestination.trim())
  const canClone =
    !!cloneUrl.trim() &&
    !!cloneDestination.trim() &&
    (!cloneFolder || !!cloneFolder.name.trim()) &&
    !isCloning
  const submit = (): void => {
    setAttempted(true)
    if (canClone && !submitDisabled) {
      onClone()
    }
  }
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    }
  }

  if (browsingDestination && runtimeEnvironmentId) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.AddRepoSteps.a93ef169b5', 'Browse host filesystem')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.AddRepoSteps.fe8e629fe3',
              'Navigate to a directory and click Select to choose it.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RemoteFileBrowser
          runtimeEnvironmentId={runtimeEnvironmentId}
          initialPath={cloneDestination || '~'}
          onSelect={(path) => {
            onDestChange(path)
            setBrowsingDestination(false)
          }}
          onCancel={() => setBrowsingDestination(false)}
        />
      </>
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t(
            'auto.components.sidebar.AddRepoSteps.cloneFromGitHubOrUrl',
            'Clone from GitHub or URL'
          )}
        </DialogTitle>
        <DialogDescription>
          {cloneTargetLabel
            ? t(
                'auto.components.sidebar.AddRepoSteps.cloneFromGitHubOnHostDescription',
                'Pick a GitHub repository or enter a Git URL, then choose where to clone it on {{value0}}.',
                { value0: cloneTargetLabel }
              )
            : t(
                'auto.components.sidebar.AddRepoSteps.cloneFromGitHubDescription',
                'Pick a GitHub repository or enter a Git URL, then choose where to clone it.'
              )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3 pt-1">
        <GitHubRepoPicker
          selectedCloneUrl={cloneUrl}
          disabled={isCloning}
          autoFocus={!focusUrlField}
          onSelect={onUrlChange}
        />

        <div className="space-y-1">
          <label htmlFor={urlFieldId} className="text-[11px] font-medium text-muted-foreground">
            {t('auto.components.sidebar.AddRepoSteps.3d4acbe693', 'Git URL')}
          </label>
          <Input
            id={urlFieldId}
            {...urlError.props}
            value={cloneUrl}
            onChange={(e) => onUrlChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t(
              'auto.components.sidebar.AddRepoSteps.b698a4a29d',
              'https://github.com/user/repo.git'
            )}
            className="h-8 text-xs"
            disabled={isCloning}
            autoFocus={focusUrlField}
          />
          {urlError.hint}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={destinationFieldId}
            className="text-[11px] font-medium text-muted-foreground"
          >
            {t('auto.components.sidebar.AddRepoSteps.cloneParentFolder', 'Parent folder')}
          </label>
          <div className="flex gap-2">
            <Input
              id={destinationFieldId}
              {...destError.props}
              value={cloneDestination}
              onChange={(e) => onDestChange(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                runtimeEnvironmentId
                  ? t(
                      'auto.components.sidebar.AddRepoSteps.remoteCloneParentPlaceholder',
                      '/home/user/projects'
                    )
                  : t('auto.components.sidebar.AddRepoSteps.2ce3f6edf8', '/path/to/destination')
              }
              className="h-8 text-xs flex-1"
              disabled={isCloning}
            />
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-2 shrink-0"
              onClick={() => {
                if (canBrowseRemoteDestination) {
                  setBrowsingDestination(true)
                  return
                }
                onPickDestination()
              }}
              disabled={isCloning || (disableDestinationPicker && !canBrowseRemoteDestination)}
              title={
                canBrowseRemoteDestination
                  ? t('auto.components.sidebar.AddRepoSteps.a93ef169b5', 'Browse host filesystem')
                  : t('auto.components.sidebar.AddRepoSteps.569326d9cc', 'Choose folder')
              }
              aria-label={
                canBrowseRemoteDestination
                  ? t('auto.components.sidebar.AddRepoSteps.a93ef169b5', 'Browse host filesystem')
                  : t('auto.components.sidebar.AddRepoSteps.569326d9cc', 'Choose folder')
              }
            >
              <Folder className="size-3.5" />
            </Button>
          </div>
          {destError.hint}
        </div>

        {cloneFolder && onFolderNameChange && (
          <CloneFolderNameField
            attempted={attempted}
            cloneFolder={cloneFolder}
            disabled={isCloning}
            onChange={onFolderNameChange}
            onKeyDown={handleKeyDown}
          />
        )}

        {cloneError && (
          <p className="text-[11px] text-destructive [overflow-wrap:anywhere]">{cloneError}</p>
        )}

        <Button onClick={submit} disabled={isCloning || submitDisabled} className="w-full">
          {isCloning
            ? t('auto.components.sidebar.AddRepoSteps.69f5b5380d', 'Cloning...')
            : t('auto.components.sidebar.AddRepoSteps.32a7256d85', 'Clone')}
        </Button>

        {/* Place progress below the button so its appearance cannot shift the target. */}
        {isCloning && cloneProgress && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{cloneProgress.phase}</span>
              <span>{cloneProgress.percent}%</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-secondary overflow-hidden">
              <div
                className="h-full rounded-full bg-foreground transition-[width] duration-300 ease-out"
                style={{ width: `${cloneProgress.percent}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </>
  )
}
