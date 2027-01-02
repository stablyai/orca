import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type RefObject
} from 'react'
import {
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Github,
  Gitlab,
  GitPullRequest,
  Paperclip,
  Search
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import type { StartPageSourceMenuState } from '@/lib/workspace/creation/start-page-composer-props'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import type { SmartNameMode } from '#shared/new-workspace/smart-workspace-source-results'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import { renderSmartWorkspaceCrossRepoDialog } from '../new-workspace/name-field/smart-workspace-cross-repo-dialog'
import { SmartWorkspaceSourceResults } from '../new-workspace/name-field/smart-workspace-source-results-surface'
import {
  useSmartWorkspaceNameFieldController,
  type SmartWorkspaceNameFieldController
} from '../new-workspace/name-field/use-smart-workspace-name-field-controller'
import { useOutdatedSourceResults } from './use-outdated-source-results'
import { StartPageSourceEmpty, TypedSourceEmpty, type SourcePage } from './StartPageSourceEmpty'

const PAGE_MODE: Record<SourcePage, SmartNameMode> = {
  all: 'smart',
  issues: 'github',
  pulls: 'github',
  gitlab: 'gitlab',
  linear: 'linear',
  jira: 'jira',
  branches: 'branches'
}

type PageRow = { page: SourcePage; label: string; Icon: ComponentType<{ className?: string }> }

function sourcePages(t: Translate): PageRow[] {
  return [
    { page: 'issues', label: t('startPage.githubIssues', 'GitHub issues'), Icon: Github },
    { page: 'pulls', label: t('startPage.pullRequests', 'Pull requests'), Icon: GitPullRequest },
    { page: 'gitlab', label: t('startPage.gitlab', 'GitLab issues and MRs'), Icon: Gitlab },
    { page: 'linear', label: t('startPage.linearIssues', 'Linear issues'), Icon: LinearIcon },
    { page: 'jira', label: t('startPage.jiraIssues', 'Jira issues'), Icon: JiraIcon },
    { page: 'branches', label: t('startPage.branches', 'Branches'), Icon: GitBranch }
  ]
}

/** GitHub lists issues and PRs together; a number or a link already says which it is. */
function pageItemType(page: SourcePage | null, query: string): 'issue' | 'pr' | undefined {
  if ((page !== 'issues' && page !== 'pulls') || /^\s*(?:#?\d+\s*$|https?:)/i.test(query)) {
    return undefined
  }
  return page === 'issues' ? 'issue' : 'pr'
}

function pageQuery(type: 'issue' | 'pr' | undefined, query: string, openOnly: boolean): string {
  if (!type) {
    return query
  }
  return query.trim() ? `is:${type} ${query}` : openOnly ? `is:${type} is:open` : `is:${type}`
}

const noop = (): void => {}

export type StartPageSourceMenuProps = {
  card: NewWorkspaceComposerCardProps
  menu: StartPageSourceMenuState
  box: RefObject<HTMLElement | null>
  /** The list's keys while typing goes on in the task; true when it took one. */
  typedKey: RefObject<((event: KeyboardEvent<HTMLElement>) => boolean) | null>
  /** Before the source is linked: `token` is its number, null for a branch. */
  onPick: (token: string | null) => void
  onClose: () => void
}

// oxlint-disable-next-line max-lines-per-function -- one menu whose rows share its search and keyboard state.
export function StartPageSourceMenu({
  card,
  menu,
  box,
  typedKey,
  onPick,
  onClose
}: StartPageSourceMenuProps): React.JSX.Element {
  const t = useTranslate()
  const typed = menu.kind === 'typed'
  const [page, setPage] = useState<SourcePage | null>(menu.kind === 'add' ? null : 'all')
  const [search, setSearch] = useState(menu.kind === 'search' ? menu.query : '')
  const [openOnly, setOpenOnly] = useState(true)
  const [lastPage, setLastPage] = useState<SourcePage | null>(null)
  const [emoji] = useState(() => new PendingWorkspaceEmojiShortcodes())
  // Chosen once, so the list doesn't change sides as it fills.
  const [side] = useState<'top' | 'bottom'>(() => {
    const rect = box.current?.getBoundingClientRect()
    return rect && rect.top < 240 && window.innerHeight - rect.bottom > rect.top ? 'bottom' : 'top'
  })
  const query = typed ? (/^\d+$/.test(menu.query) ? `#${menu.query}` : menu.query) : search
  const githubItemType = pageItemType(page, query)
  const controller = useSmartWorkspaceNameFieldController({
    findsSources: true,
    githubItemType,
    githubTitleType: pageItemType(page, ''),
    repos: card.eligibleRepos,
    selectedRepo: card.selectedRepo,
    repoId: card.repoId,
    onRepoChange: card.onRepoChange,
    value: pageQuery(githubItemType, query, openOnly),
    onValueChange: noop,
    pendingEmojiShortcodes: emoji,
    onGitHubItemSelect: (item, switchedTarget) => {
      onPick(`#${item.number}`)
      card.onSmartGitHubItemSelect(item, switchedTarget)
    },
    onGitLabItemSelect: (item) => {
      onPick(`${item.type === 'mr' ? 'MR !' : '#'}${item.number}`)
      card.onSmartGitLabItemSelect(item)
    },
    onBranchSelect: (refName, localBranchName) => {
      onPick(null)
      card.onSmartBranchSelect(refName, localBranchName)
    },
    onLinearIssueSelect: (issue) => {
      onPick(issue.identifier)
      card.onSmartLinearIssueSelect(issue)
    },
    onJiraIssueSelect: (issue, sourceContext, options) => {
      onPick(issue.key)
      card.onSmartJiraIssueSelect?.(issue, sourceContext, options)
    },
    onOpenJiraSettings: card.onOpenJiraSettings,
    selectedSource: null,
    onClearSelectedSource: noop,
    githubSourceContext: card.smartNameGitHubSourceContext,
    jiraSourceContext: card.smartNameJiraSourceContext,
    // # is for issues and PRs; a branch isn't something a sentence names.
    branchesEnabled: !typed && (card.branchesEnabled ?? true) && card.selectedRepoIsGit,
    repoBackedSourcesDisabled: card.repoBackedSourcesDisabled || !card.selectedRepoIsGit,
    repoBackedSearchRepos: card.repoBackedSearchRepos,
    allowCrossRepoProjectAdd: card.allowSmartNameAddProject,
    crossRepoSwitchTarget: card.smartNameRepoSwitchTarget
  })
  const { rows, resolvedCommandValue, setCommandValue, setMode, localInputRef } = controller
  const { outdated, searching } = useOutdatedSourceResults(controller)
  useImperativeHandle(typedKey, () => (event) => {
    if (isImeOwnedKeyboardEvent(event) || event.metaKey || event.ctrlKey || event.altKey) {
      return false
    }
    if (event.key === 'Escape') {
      onClose()
      return true
    }
    if (event.shiftKey) {
      return false
    }
    const index = rows.findIndex(({ value }) => value === resolvedCommandValue)
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length > 0) {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCommandValue(rows[(index + step + rows.length) % rows.length].value)
      return true
    }
    if (event.key !== 'Enter' && event.key !== 'Tab') {
      return false
    }
    if (outdated) {
      return true
    }
    const row = rows[index]
    if (row) {
      controller.handleSelect(row)
      return true
    }
    // The results are still on their way, so Enter is a pick that came early, not a send.
    return event.key === 'Enter' && (controller.loading || controller.isQueryStale)
  })

  const menuRoot = useRef<HTMLDivElement>(null)
  const openPage = (next: SourcePage | null): void => {
    setSearch('')
    setOpenOnly(true)
    setMode(PAGE_MODE[next ?? 'all'])
    setLastPage(page)
    setPage(next)
  }
  const focusPage = useCallback((): void => {
    if (!typed) {
      const target = page === null ? menuRoot.current : localInputRef.current
      target?.focus({ preventScroll: true })
    }
  }, [localInputRef, page, typed])
  useEffect(focusPage, [focusPage])
  const canGoBack = menu.kind === 'add' && page !== null
  // The search field sits on top of a menu that grows upwards, so only a fixed height keeps it still.
  const height = 'min(var(--radix-popover-content-available-height,20rem),20rem)'
  const fillsPanel = !typed && page !== null

  return (
    <>
      <Popover
        // The question about another repository's link takes the menu's place.
        open={controller.crossRepoPrompt === null}
        onOpenChange={(open) => {
          if (!open) {
            onClose()
          }
        }}
      >
        <PopoverAnchor virtualRef={box} />
        <PopoverContent
          data-start-page-source-menu={menu.kind}
          aria-label={t('startPage.fromSource', 'From an issue, PR or branch')}
          side={side}
          align="start"
          sideOffset={6}
          avoidCollisions={false}
          tone="search"
          className="flex w-[var(--radix-popover-trigger-width)] flex-col"
          style={fillsPanel ? { height } : { maxHeight: height }}
          onMouseDown={(event) => {
            // Typing goes on in the task.
            if (typed) {
              event.preventDefault()
            }
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            focusPage()
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (document.activeElement === document.body) {
              focusOpenStartPage()
            }
          }}
          onEscapeKeyDown={(event) => {
            if (typed) {
              // The task's own keys close it.
              event.preventDefault()
            } else if (canGoBack) {
              event.preventDefault()
              openPage(null)
            }
          }}
          onInteractOutside={(event) => {
            const { target } = event
            if (
              target instanceof Element &&
              (typed ? box.current?.contains(target) : target.closest('[data-start-page-add]'))
            ) {
              event.preventDefault()
            }
          }}
        >
          {page === null ? (
            <AddList
              root={menuRoot}
              attach={menu.kind === 'add' ? menu.attach : null}
              pages={availablePages(controller, t)}
              initial={lastPage}
              onClose={onClose}
              onOpen={openPage}
            />
          ) : (
            <Command
              value={resolvedCommandValue}
              onValueChange={(next) => {
                // cmdk picks a first row again whenever the list changes under a stale query.
                if (!controller.isQueryStale) {
                  setCommandValue(next)
                }
              }}
              shouldFilter={false}
              surface="inline"
              className="min-h-0"
            >
              {typed ? null : (
                <SearchHeader
                  inputRef={controller.setInputNode}
                  defaultPlaceholder={controller.placeholder}
                  page={page}
                  search={search}
                  onSearch={setSearch}
                  outdated={outdated}
                  onBack={canGoBack ? () => openPage(null) : null}
                />
              )}
              <SmartWorkspaceSourceResults
                startPage
                controller={controller}
                t={t}
                fillsPanel={fillsPanel}
                outdated={outdated}
                searching={searching}
                loadingLabel={
                  query.trim()
                    ? t('startPage.searchingFor', 'Searching for “{{query}}”…', {
                        query: query.trim()
                      })
                    : t('common.loading', 'Loading…')
                }
                emptyState={
                  typed ? (
                    <TypedSourceEmpty query={query} />
                  ) : (
                    <StartPageSourceEmpty
                      page={page}
                      Icon={sourcePages(t).find((row) => row.page === page)?.Icon ?? Search}
                      query={search}
                      openOnly={openOnly}
                      onShowClosed={() => {
                        setOpenOnly(false)
                        localInputRef.current?.focus({ preventScroll: true })
                      }}
                    />
                  )
                }
              />
            </Command>
          )}
        </PopoverContent>
      </Popover>
      {renderSmartWorkspaceCrossRepoDialog(controller, t)}
    </>
  )
}

function availablePages(controller: SmartWorkspaceNameFieldController, t: Translate): PageRow[] {
  return sourcePages(t).filter(({ page }) =>
    controller.availableModes.some(({ id }) => id === PAGE_MODE[page])
  )
}

function AddList({
  root,
  attach,
  pages,
  initial,
  onClose,
  onOpen
}: {
  root: RefObject<HTMLDivElement | null>
  attach: (() => void) | null
  pages: PageRow[]
  /** The page Back came from. */
  initial: SourcePage | null
  onClose: () => void
  onOpen: (page: SourcePage) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [highlighted, setHighlighted] = useState<string>(initial ?? '')
  return (
    <Command
      ref={root}
      label={t('startPage.add', 'Add files, issues and more')}
      value={highlighted}
      onValueChange={setHighlighted}
      surface="inline"
      className="min-h-0"
      onKeyDown={(event) => {
        const page = pages.find((row) => row.page === highlighted)?.page
        if (event.key === 'ArrowRight' && page) {
          event.preventDefault()
          onOpen(page)
        }
      }}
    >
      <CommandList className="max-h-none min-h-0 flex-1">
        {attach ? (
          <CommandGroup variant="search" heading={t('startPage.addHeading', 'Add')}>
            <CommandItem
              value="attach"
              selection="subtle"
              density="search"
              onSelect={() => {
                onClose()
                attach()
              }}
            >
              <Paperclip className="size-3.5 text-muted-foreground" />
              {t('startPage.attachFiles', 'Attach files')}
            </CommandItem>
          </CommandGroup>
        ) : null}
        {pages.length > 0 ? (
          <CommandGroup variant="search" heading={t('startPage.linkHeading', 'Link')}>
            {pages.map(({ page, label, Icon }) => (
              <CommandItem
                key={page}
                value={page}
                selection="subtle"
                density="search"
                onSelect={() => onOpen(page)}
              >
                <Icon className="size-3.5 text-muted-foreground" />
                {label}
                <ChevronRight className="ml-auto size-3.5 text-muted-foreground" />
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
      </CommandList>
    </Command>
  )
}

function SearchHeader({
  inputRef,
  defaultPlaceholder,
  page,
  search,
  onSearch,
  outdated,
  onBack
}: {
  inputRef: SmartWorkspaceNameFieldController['setInputNode']
  defaultPlaceholder: string
  page: SourcePage
  search: string
  onSearch: (search: string) => void
  outdated: boolean
  onBack: (() => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  const placeholder =
    page === 'issues'
      ? t('startPage.searchGithubIssues', 'Search GitHub issues')
      : page === 'pulls'
        ? t('startPage.searchPullRequests', 'Search pull requests')
        : defaultPlaceholder
  return (
    <CommandInput
      ref={inputRef}
      variant="search"
      iconClassName="hidden"
      leading={
        onBack ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            tabIndex={-1}
            aria-label={t('common.back', 'Back')}
            className="mr-[5px] -ml-[5px]"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onBack}
          >
            <ChevronLeft className="size-3.5" />
          </Button>
        ) : (
          <Search aria-hidden="true" className="mr-2.5 size-3.5 shrink-0 text-muted-foreground" />
        )
      }
      value={search}
      onValueChange={onSearch}
      placeholder={placeholder}
      onKeyDown={(event) => {
        const { selectionStart, selectionEnd } = event.currentTarget
        if (event.key === 'Enter' && outdated) {
          event.preventDefault()
          return
        }
        if (
          onBack &&
          !isImeOwnedKeyboardEvent(event) &&
          ((event.key === 'ArrowLeft' && selectionStart === 0 && selectionEnd === 0) ||
            (event.key === 'Backspace' && search === ''))
        ) {
          event.preventDefault()
          onBack()
        }
      }}
    />
  )
}
