import { memo, useEffect, useRef } from 'react'
import { Folder, FolderGit2, GitBranch, GitBranchPlus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { formatShortDisplayPath } from '../../../../../../shared/bots/bot-workspace-picker-search'
import { PickerGroupHeading } from '../../NativeChatPickerGroupHeading'
import { PickerListbox, PickerOptionButton, PickerStatus } from './NativeChatPickerParts'
import type {
  NativeChatWorkspacePickerState,
  WorkspacePickerChoice
} from './use-native-chat-workspace-command'

export const NativeChatWorkspacePickerMenu = memo(function NativeChatWorkspacePickerMenu({
  workspacePicker,
  listboxId
}: {
  workspacePicker: NativeChatWorkspacePickerState
  listboxId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeItemRef = useRef<HTMLButtonElement | null>(null)
  const { items, activeIndex, command, scopedRepo, showAllRepos, toggleShowAllRepos, choose } =
    workspacePicker

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, items])

  if (!workspacePicker.open || !command) {
    return null
  }

  return (
    <PickerListbox id={listboxId}>
      {command === 'repo' ? (
        <PickerGroupHeading kind="repos" />
      ) : (
        <div className="flex items-center justify-between gap-2 px-2 pb-1 pt-1.5">
          <span className="truncate text-2xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {scopedRepo && !showAllRepos
              ? t(
                  'components.native-chat.workspacePicker.worktreesInRepo',
                  'Worktrees in {{repo}}',
                  {
                    repo: scopedRepo.displayName
                  }
                )
              : t('components.native-chat.workspacePicker.worktrees', 'Worktrees')}
          </span>
          {scopedRepo ? (
            <button
              type="button"
              onPointerDown={(event) => event.preventDefault()}
              onClick={toggleShowAllRepos}
              className="shrink-0 rounded-sm px-1.5 py-0.5 text-2xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {showAllRepos
                ? t('components.native-chat.workspacePicker.filterToRepo', 'Filter to {{repo}}', {
                    repo: scopedRepo.displayName
                  })
                : t('components.native-chat.workspacePicker.showAll', 'Show all')}
            </button>
          ) : null}
        </div>
      )}

      {items.length === 0 ? (
        <PickerStatus>
          {command === 'repo'
            ? t('components.native-chat.workspacePicker.noRepos', 'No matching repositories found')
            : scopedRepo && !showAllRepos && scopedRepo.kind === 'folder'
              ? t(
                  'components.native-chat.workspacePicker.folderRepoNoWorktrees',
                  '{{repo}} is a folder project and has no git worktrees',
                  { repo: scopedRepo.displayName }
                )
              : t(
                  'components.native-chat.workspacePicker.noWorktrees',
                  'No matching worktrees found'
                )}
        </PickerStatus>
      ) : (
        items.map((item, index) => (
          <WorkspacePickerOption
            key={choiceKey(item)}
            item={item}
            index={index}
            activeIndex={activeIndex}
            listboxId={listboxId}
            activeItemRef={activeItemRef}
            showRepoLabel={!scopedRepo || showAllRepos}
            onChoose={() => choose(item)}
          />
        ))
      )}
    </PickerListbox>
  )
})

function choiceKey(item: WorkspacePickerChoice): string {
  if (item.kind === 'repo') {
    return `repo:${item.repo.hostId}:${item.repo.id}`
  }
  if (item.kind === 'worktree') {
    return `worktree:${item.worktree.hostId}:${item.worktree.id}`
  }
  return `new-worktree:${item.repo ? `${item.repo.hostId}:${item.repo.id}` : 'auto'}`
}

function WorkspacePickerOption({
  item,
  index,
  activeIndex,
  listboxId,
  activeItemRef,
  showRepoLabel,
  onChoose
}: {
  item: WorkspacePickerChoice
  index: number
  activeIndex: number
  listboxId: string
  activeItemRef: React.MutableRefObject<HTMLButtonElement | null>
  showRepoLabel: boolean
  onChoose: () => void
}): React.JSX.Element {
  const t = useTranslate()

  if (item.kind === 'repo') {
    const { repo } = item
    const Icon = repo.kind === 'folder' ? Folder : FolderGit2
    return (
      <PickerOptionButton
        id={`${listboxId}-option-${index}`}
        selected={index === activeIndex}
        activeItemRef={activeItemRef}
        onChoose={onChoose}
        title={repo.path}
      >
        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {repo.displayName}
            </span>
            {repo.isBoundProject ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.25 text-3xs font-medium text-muted-foreground">
                {t('components.native-chat.workspacePicker.boundBadge', 'Project')}
              </span>
            ) : null}
            {repo.hostLabel ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.25 text-3xs text-muted-foreground">
                {repo.hostLabel}
              </span>
            ) : null}
          </span>
          <span className="block truncate font-mono text-xs text-muted-foreground">
            {formatShortDisplayPath(repo.path)}
          </span>
        </span>
      </PickerOptionButton>
    )
  }

  if (item.kind === 'worktree') {
    const { worktree } = item
    const Icon = worktree.isFolderWorkspace ? Folder : GitBranch
    const primaryLabel = worktree.branch || worktree.displayName
    const shortPath = formatShortDisplayPath(worktree.path)
    const repoLabel = worktree.isFolderWorkspace
      ? t('components.native-chat.workspacePicker.folderLabel', 'Folder')
      : worktree.repoName
    const subtitle = showRepoLabel && repoLabel ? `${repoLabel} · ${shortPath}` : shortPath
    return (
      <PickerOptionButton
        id={`${listboxId}-option-${index}`}
        selected={index === activeIndex}
        activeItemRef={activeItemRef}
        onChoose={onChoose}
        title={worktree.path}
      >
        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate font-mono text-chat-code font-medium text-foreground">
              {primaryLabel}
            </span>
            {worktree.displayName && worktree.displayName !== primaryLabel ? (
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {worktree.displayName}
              </span>
            ) : null}
            {worktree.hostLabel ? (
              <span className="shrink-0 rounded bg-muted px-1 py-0.25 text-3xs text-muted-foreground">
                {worktree.hostLabel}
              </span>
            ) : null}
          </span>
          <span className="block truncate font-mono text-xs text-muted-foreground">{subtitle}</span>
        </span>
      </PickerOptionButton>
    )
  }

  return (
    <PickerOptionButton
      id={`${listboxId}-option-${index}`}
      selected={index === activeIndex}
      activeItemRef={activeItemRef}
      onChoose={onChoose}
    >
      <GitBranchPlus className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">
          {t('components.native-chat.workspacePicker.createNewWorktree', 'Create new worktree…')}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {item.repo
            ? t(
                'components.native-chat.workspacePicker.createNewWorktreeInRepo',
                'Start a worker in a new worktree for {{repo}}',
                { repo: item.repo.displayName }
              )
            : t(
                'components.native-chat.workspacePicker.createNewWorktreeAny',
                'Ask the bot to create a new worktree for this task'
              )}
        </span>
      </span>
    </PickerOptionButton>
  )
}
