import { useCallback, useRef } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import {
  applyWorkspaceEmojiSuggestion,
  type WorkspaceEmojiReplacement,
  type getActiveWorkspaceEmojiShortcode
} from '@/lib/workspace/display/workspace-emoji-shortcodes'
import type { StandardEmojiShortcodeEntry } from '../../../../../shared/text/emoji-shortcode-catalog'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { buildTaskSourceContextFromRepo } from '../../../../../shared/work-items/task-source-context'
import type {
  JiraIssueSelectOptions,
  RepoOption,
  RowEntry,
  SmartWorkspaceNameFieldProps
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import { getRepoSlugCached, sameSlug } from '../source-search/smart-workspace-repo-slug'
import type { useWorkItemSourceSearch } from '../source-search/use-work-item-source-search'
import type { useSmartWorkspaceFieldFocusControls } from './use-smart-workspace-field-focus-controls'
import type { useWorkItemSourcePresentation } from '../source-search/use-work-item-source-presentation'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { appStoreActions } from '@/store/actions'
import {
  scheduleReplacementFocus,
  writeReplacementToFocusedInput
} from '@/components/workspace-emoji/emoji-replacement-input'

type Foundation = ReturnType<typeof useWorkItemSourceSearch> &
  SmartWorkspaceNameFieldProps &
  ReturnType<typeof useSmartWorkspaceFieldFocusControls> & { completeCurrentValue: () => void }
type Presentation = ReturnType<typeof useWorkItemSourcePresentation> & {
  activeEmojiShortcode: ReturnType<typeof getActiveWorkspaceEmojiShortcode>
}

export function useSmartWorkspaceNameFieldActions(
  foundation: Foundation,
  presentation: Presentation
) {
  const {
    resolveRow,
    completeCurrentValue,
    onBranchSelect,
    onGitHubItemSelect,
    onGitLabItemSelect,
    onJiraIssueSelect,
    onItsaplanIssueSelect,
    onLinearIssueSelect,
    onValueChange,
    setOpen,
    selectedSource,
    setEmojiCursor,
    cancelLocalInputFocusFrame,
    localInputFocusFrameRef,
    localInputRef,
    value,
    crossRepoPrompt,
    handledCrossRepoUrlRef,
    debouncedQuery,
    setGithubLoading,
    onRepoChange,
    setCrossRepoPrompt,
    selectedRepo,
    allowCrossRepoProjectAdd,
    repoSlugCacheRef
  } = foundation
  const addRepo = appStoreActions.addRepo
  const { selectJiraAccount, activeEmojiShortcode } = presentation

  const handleSelect = useCallback(
    (row: RowEntry, options?: JiraIssueSelectOptions) => {
      if (row.kind === 'jira-account') {
        // Choosing an account accepts the URL, so its issue links without a second pick.
        completeCurrentValue()
        selectJiraAccount(row.site.id)
        return
      }
      // Why: held rows remain selectable while the live query leads debounce.
      if (row.kind === 'use-name' || row.kind === 'create-branch') {
        onValueChange(row.name)
      } else if (row.kind === 'github') {
        onGitHubItemSelect(row.item)
      } else if (row.kind === 'gitlab') {
        onGitLabItemSelect?.(row.item)
      } else if (row.kind === 'branch') {
        onBranchSelect(row.refName, row.localBranchName)
      } else if (row.kind === 'jira') {
        const sourceContext = resolveRow(row)?.taskSourceContext
        if (!sourceContext) {
          toast.error(
            translate(
              'auto.components.new.workspace.SmartWorkspaceNameField.jiraSelectBindFailed',
              'Couldn’t link this Jira issue. Pick the matching site or reconnect Jira, then try again.'
            )
          )
          return
        }
        onJiraIssueSelect?.(row.issue, sourceContext, options)
      } else if (row.kind === 'itsaplan') {
        const sourceContext = resolveRow(row)?.taskSourceContext
        if (!sourceContext) {
          toast.error(
            translate(
              'taskProviders.itsaplan.linkSourceUnavailable',
              "Couldn't link this It's a Plan issue. Reconnect It's a Plan, then try again."
            )
          )
          return
        }
        onItsaplanIssueSelect?.(row.issue, sourceContext)
      } else {
        onLinearIssueSelect(row.issue)
      }
      setOpen(false)
    },
    [
      resolveRow,
      completeCurrentValue,
      onBranchSelect,
      onGitHubItemSelect,
      onGitLabItemSelect,
      onJiraIssueSelect,
      onItsaplanIssueSelect,
      onLinearIssueSelect,
      onValueChange,
      setOpen,
      selectJiraAccount
    ]
  )
  const openSelectedSource = useCallback((): void => {
    if (selectedSource?.url) {
      openAppHttpLink(selectedSource.url)
    }
  }, [selectedSource?.url])
  const applyEmojiReplacement = useCallback(
    (replacement: WorkspaceEmojiReplacement, refocus = true): void => {
      writeReplacementToFocusedInput(localInputRef.current, replacement)
      onValueChange(replacement.value)
      setEmojiCursor(null)
      cancelLocalInputFocusFrame()
      if (refocus) {
        scheduleReplacementFocus(localInputFocusFrameRef, localInputRef, replacement)
      }
    },
    [
      cancelLocalInputFocusFrame,
      localInputFocusFrameRef,
      localInputRef,
      onValueChange,
      setEmojiCursor
    ]
  )
  const handleEmojiSelect = useCallback(
    (suggestion: StandardEmojiShortcodeEntry): void => {
      if (!activeEmojiShortcode) {
        return
      }
      applyEmojiReplacement(applyWorkspaceEmojiSuggestion(value, activeEmojiShortcode, suggestion))
    },
    [activeEmojiShortcode, applyEmojiReplacement, value]
  )
  const currentLink = useLatestHandler(() => crossRepoPrompt?.link)
  const lookup = useRef(0)
  const acceptGitHubLink = useCallback(
    async (targetRepo: RepoOption): Promise<void> => {
      if (!crossRepoPrompt || currentLink() !== crossRepoPrompt.link) {
        return
      }
      const request = ++lookup.current
      const current = () => request === lookup.current && currentLink() === crossRepoPrompt.link
      handledCrossRepoUrlRef.current = debouncedQuery.trim()
      setGithubLoading(true)
      try {
        const sourceContext = buildTaskSourceContextFromRepo({
          provider: 'github',
          projectId: targetRepo.id,
          repo: targetRepo
        })
        const item = await lookupGitHubWorkItemByOwnerRepoForSource({
          repoPath: targetRepo.path,
          repoId: targetRepo.id,
          sourceContext,
          owner: crossRepoPrompt.link.slug.owner,
          repo: crossRepoPrompt.link.slug.repo,
          ...(crossRepoPrompt.link.slug.host ? { host: crossRepoPrompt.link.slug.host } : {}),
          number: crossRepoPrompt.link.number,
          type: crossRepoPrompt.link.type,
          wakeWslDistro: true
        }).catch(() => {
          if (!current()) {
            return undefined
          }
          toast.error(
            translate('workspace.sourceSearch.failed', 'Could not search {{value0}}.', {
              value0: 'GitHub'
            })
          )
          return undefined
        })
        if (!current()) {
          return
        }
        if (item === null && targetRepo === selectedRepo) {
          setCrossRepoPrompt((prompt) => (prompt?.link === crossRepoPrompt.link ? null : prompt))
        }
        if (!item) {
          return
        }
        onRepoChange(targetRepo.id)
        onGitHubItemSelect({ ...item, repoId: targetRepo.id } as GitHubWorkItem)
        setOpen(false)
        setCrossRepoPrompt(null)
      } finally {
        if (current()) {
          setGithubLoading(false)
        }
      }
    },
    [
      crossRepoPrompt,
      currentLink,
      debouncedQuery,
      handledCrossRepoUrlRef,
      onGitHubItemSelect,
      onRepoChange,
      selectedRepo,
      setCrossRepoPrompt,
      setGithubLoading,
      setOpen
    ]
  )
  const handleUseCurrentRepo = useCallback(async (): Promise<void> => {
    if (!selectedRepo) {
      return
    }
    await acceptGitHubLink(selectedRepo)
  }, [acceptGitHubLink, selectedRepo])
  const handleAddMatchingRepo = useCallback(async (): Promise<void> => {
    if (!crossRepoPrompt || !allowCrossRepoProjectAdd) {
      return
    }
    const request = lookup.current
    const added = await addRepo()
    if (!added || lookup.current !== request || currentLink() !== crossRepoPrompt.link) {
      return
    }
    const sourceContext = buildTaskSourceContextFromRepo({
      provider: 'github',
      projectId: added.id,
      repo: added
    })
    const slug = await getRepoSlugCached(added, sourceContext, repoSlugCacheRef.current, {
      wake: true
    })
    if (
      lookup.current === request &&
      currentLink() === crossRepoPrompt.link &&
      slug &&
      sameSlug(slug, crossRepoPrompt.link.slug)
    ) {
      setCrossRepoPrompt((prompt) =>
        prompt === crossRepoPrompt ? { ...prompt, matchingRepo: added } : prompt
      )
      await acceptGitHubLink(added)
    }
  }, [
    acceptGitHubLink,
    addRepo,
    allowCrossRepoProjectAdd,
    crossRepoPrompt,
    currentLink,
    repoSlugCacheRef,
    setCrossRepoPrompt
  ])
  const dismissCrossRepoPrompt = useCallback((): void => {
    lookup.current++
    setGithubLoading(false)
    handledCrossRepoUrlRef.current = debouncedQuery.trim()
    setCrossRepoPrompt(null)
  }, [debouncedQuery, handledCrossRepoUrlRef, setCrossRepoPrompt, setGithubLoading])

  return {
    handleSelect,
    openSelectedSource,
    applyEmojiReplacement,
    handleEmojiSelect,
    acceptGitHubLink,
    handleUseCurrentRepo,
    handleAddMatchingRepo,
    dismissCrossRepoPrompt
  }
}
