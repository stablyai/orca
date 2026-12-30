import React, { useId } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import SmartWorkspaceNameField from '@/components/new-workspace/SmartWorkspaceNameField'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { shouldShowComposerBaseRefPicker } from '../branch-selection/base-ref-picker-visibility'
import { ComposerBaseRefPicker } from '../branch-selection/ComposerBaseRefPicker'
import { ComposerBranchChoice } from '../branch-selection/ComposerBranchChoice'
import type { SmartWorkspaceNameFieldProps } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

type NewWorkspaceComposerNameSectionProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'nameInputRef'
  | 'eligibleRepos'
  | 'selectedRepo'
  | 'repoId'
  | 'onRepoChange'
  | 'name'
  | 'onNameValueChange'
  | 'pendingEmojiShortcodes'
  | 'onSmartGitHubItemSelect'
  | 'onSmartGitLabItemSelect'
  | 'onSmartBranchSelect'
  | 'onSmartLinearIssueSelect'
  | 'onSmartJiraIssueSelect'
  | 'onSmartMatterIssueSelect'
  | 'onOpenJiraSettings'
  | 'smartNameSelection'
  | 'onClearSmartNameSelection'
  | 'smartNameGitHubSourceContext'
  | 'smartNameJiraSourceContext'
  | 'smartNameMatterSourceContext'
  | 'selectedRepoRequiresConnection'
  | 'selectedRepoIsGit'
  | 'branchesEnabled'
  | 'repoBackedSourcesDisabled'
  | 'repoBackedSearchRepos'
  | 'allowSmartNameAddProject'
  | 'smartNameRepoSwitchTarget'
  | 'onSmartNameModeChange'
  | 'smartNameMode'
  | 'forkPushWarning'
  | 'canReuseSelectedBranch'
  | 'reuseSelectedBranch'
  | 'reuseEligibleBranch'
  | 'branchNameOverride'
  | 'onBranchNameOverrideChange'
  | 'onReuseSelectedBranchChange'
  | 'onOpenSelectedBranchWorkspace'
  | 'baseBranch'
  | 'onBaseBranchChange'
  | 'startFromResetHint'
> & {
  onNamePlainEnter: () => void
  /** The start page draws the field alone; its branch choices sit in the page's own rows. */
  startPage?: SmartWorkspaceNameFieldProps['startPage']
}

export function NewWorkspaceComposerNameSection({
  nameInputRef,
  eligibleRepos,
  selectedRepo,
  repoId,
  onRepoChange,
  name,
  onNameValueChange,
  pendingEmojiShortcodes,
  onSmartGitHubItemSelect,
  onSmartGitLabItemSelect,
  onSmartBranchSelect,
  onSmartLinearIssueSelect,
  onSmartJiraIssueSelect,
  onSmartMatterIssueSelect,
  onOpenJiraSettings,
  smartNameSelection,
  onClearSmartNameSelection,
  smartNameGitHubSourceContext,
  smartNameJiraSourceContext,
  smartNameMatterSourceContext,
  selectedRepoRequiresConnection,
  selectedRepoIsGit,
  branchesEnabled = true,
  repoBackedSourcesDisabled = false,
  repoBackedSearchRepos,
  allowSmartNameAddProject = true,
  smartNameRepoSwitchTarget = 'project',
  onSmartNameModeChange,
  smartNameMode,
  onNamePlainEnter,
  forkPushWarning,
  canReuseSelectedBranch,
  reuseSelectedBranch,
  reuseEligibleBranch,
  branchNameOverride,
  onBranchNameOverrideChange,
  onReuseSelectedBranchChange,
  onOpenSelectedBranchWorkspace,
  baseBranch,
  onBaseBranchChange,
  startFromResetHint,
  startPage
}: NewWorkspaceComposerNameSectionProps): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const bare = startPage !== undefined
  const showBaseRefPicker =
    !bare &&
    Boolean(onBaseBranchChange) &&
    shouldShowComposerBaseRefPicker({
      selectedRepoIsGit,
      branchesEnabled,
      smartNameMode: smartNameMode ?? 'smart',
      smartNameSelectionKind: smartNameSelection?.kind ?? null
    })
  return (
    <div
      className={cn('min-w-0', !bare && 'space-y-1')}
      data-contextual-tour-target="workspace-creation-name"
    >
      <div className={cn('flex items-center justify-between gap-2', bare && 'sr-only')}>
        <label
          htmlFor={inputId}
          className="min-w-0 truncate text-xs font-medium text-muted-foreground"
        >
          {bare
            ? t('startPage.nameLabel', 'Workspace name or source')
            : selectedRepoIsGit
              ? t('auto.components.NewWorkspaceComposerCard.ac3748dcda', 'Create From')
              : t('auto.components.NewWorkspaceComposerCard.0ee17638fe', 'Workspace name')}{' '}
          <span className="text-muted-foreground/70">
            {t('auto.components.NewWorkspaceComposerCard.0c5d6a479c', '[Optional]')}
          </span>
        </label>
        {showBaseRefPicker && onBaseBranchChange ? (
          <ComposerBaseRefPicker
            repoId={repoId}
            baseBranch={baseBranch}
            onBaseBranchChange={onBaseBranchChange}
            resetHint={startFromResetHint}
            readOnly={selectedRepoRequiresConnection}
            focusAfterPickRef={nameInputRef}
          />
        ) : null}
      </div>
      <SmartWorkspaceNameField
        // A folder's plain name must not outlive its project.
        key={startPage && String(selectedRepoIsGit)}
        inputId={inputId}
        inputRef={nameInputRef}
        repos={eligibleRepos}
        selectedRepo={selectedRepo}
        repoId={repoId}
        onRepoChange={onRepoChange}
        value={name}
        onValueChange={onNameValueChange}
        pendingEmojiShortcodes={pendingEmojiShortcodes}
        onGitHubItemSelect={onSmartGitHubItemSelect}
        onGitLabItemSelect={onSmartGitLabItemSelect}
        onBranchSelect={onSmartBranchSelect}
        onLinearIssueSelect={onSmartLinearIssueSelect}
        onJiraIssueSelect={onSmartJiraIssueSelect}
        onMatterIssueSelect={onSmartMatterIssueSelect}
        onOpenJiraSettings={onOpenJiraSettings}
        selectedSource={smartNameSelection}
        onClearSelectedSource={onClearSmartNameSelection}
        githubSourceContext={smartNameGitHubSourceContext}
        jiraSourceContext={smartNameJiraSourceContext}
        matterSourceContext={smartNameMatterSourceContext}
        disabled={selectedRepoRequiresConnection}
        disabledPlaceholder={t(
          'auto.components.NewWorkspaceComposerCard.connectProjectFirst',
          'Connect this project first'
        )}
        startPage={startPage}
        textOnly={!selectedRepoIsGit}
        branchesEnabled={branchesEnabled && selectedRepoIsGit}
        // A plain folder has no repo to search, but Linear and Jira issues still link.
        repoBackedSourcesDisabled={repoBackedSourcesDisabled || !selectedRepoIsGit}
        repoBackedSearchRepos={repoBackedSearchRepos}
        allowCrossRepoProjectAdd={allowSmartNameAddProject}
        crossRepoSwitchTarget={smartNameRepoSwitchTarget}
        onActiveSourceModeChange={onSmartNameModeChange}
        onPlainEnter={onNamePlainEnter}
      />
      {bare ? null : (
        <>
          <Collapse open={Boolean(forkPushWarning)} className="-mt-1 flow-root">
            {forkPushWarning ? (
              <p className="flex items-start gap-1.5 pt-1 text-[11px] text-status-warning">
                <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                <span>{forkPushWarning}</span>
              </p>
            ) : null}
          </Collapse>
          <div
            className={cn(
              'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
              canReuseSelectedBranch ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
            )}
            aria-hidden={!canReuseSelectedBranch}
            inert={!canReuseSelectedBranch}
          >
            <div className="min-h-0">
              <div className="pt-3">
                <ComposerBranchChoice
                  existingBranchName={reuseEligibleBranch ?? smartNameSelection?.label}
                  reuseSelectedBranch={reuseSelectedBranch}
                  onReuseSelectedBranchChange={onReuseSelectedBranchChange}
                  branchNameOverride={branchNameOverride}
                  onBranchNameOverrideChange={onBranchNameOverrideChange}
                  onOpenSelectedBranchWorkspace={onOpenSelectedBranchWorkspace}
                  disabled={!canReuseSelectedBranch}
                />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
