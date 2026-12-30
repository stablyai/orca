import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  Text,
  View,
  type TextInputInstance
} from 'react-native'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { JiraSite, JiraSiteSelection } from '../../../../../src/shared/jira/jira-types'
import {
  isBlockingJiraUrlIntent,
  type SmartWorkspaceSourceRow as SourceRow,
  type SmartNameMode
} from '../../../../../src/shared/new-workspace/smart-workspace-source-results'
import {
  MR_STATE_FILTER_OPTIONS,
  resolveAvailableSmartModes,
  resolveDefaultSmartMode,
  SMART_MODE_OPTIONS,
  type SmartModeAvailabilityInput,
  type SourcePage,
  type SmartModeOption
} from '../mobile-smart-source-modes'
import type { MrStateFilter } from '../mobile-composer-source-types'
import { lookupGitHubItemByOwnerRepo, type PasteRepoCandidate } from '../smart-source-paste-intent'
import { useSmartWorkspaceSource } from '../use-smart-workspace-source'
import type { MobileComposerSource } from '../use-mobile-composer-source'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { smartWorkspaceSourceDrawerStylesSheet } from './smart-workspace-source-drawer-styles'
import { TextField } from '../../../components/composer-input/TextField'
import { SmartSourceModeIcon } from './SmartSourceModeIcon'
import { SmartWorkspaceSourceRow } from './SmartWorkspaceSourceRow'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { runAfterInteractions } from '../../../platform/after-interactions'
import { useThemedStyles } from '../../../theme/themed-styles'
import { RisenSheetRows } from '../../../components/bottom-drawer/second-tap-guard'
import { dragDismissesKeyboard } from '../../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../../components/list/SearchScroll'

// Delay focus like MobileSearchField: native autoFocus may not raise keyboard during drawer animation.
const SOURCE_INPUT_FOCUS_DELAY_MS = 120

type Props = {
  visible: boolean
  client: RpcClient | null
  composer: MobileComposerSource
  page?: SourcePage
  availability: SmartModeAvailabilityInput
  repoId: string | null
  repos: readonly PasteRepoCandidate[]
  linearWorkspaceId?: string | null
  jiraSiteId?: JiraSiteSelection | null
  jiraSites?: readonly JiraSite[]
  sshReady: boolean
  onRepoChange: (repoId: string) => void
  /** `picked` is absent when it closes without a pick. */
  onClose: (picked?: 'name' | 'source') => void
}

const NO_JIRA_SITES: readonly JiraSite[] = []

function useSourceSearchFocus(visible: boolean) {
  const inputRef = useRef<TextInputInstance>(null)
  // Focus after opening interactions settle; native autoFocus alone may show no keyboard.
  useEffect(() => {
    if (!visible) {
      return
    }
    let timeout: ReturnType<typeof setTimeout> | undefined
    const task = runAfterInteractions(() => {
      timeout = setTimeout(() => {
        inputRef.current?.focus()
      }, SOURCE_INPUT_FOCUS_DELAY_MS)
    })
    return () => {
      task.cancel()
      if (timeout) {
        clearTimeout(timeout)
      }
    }
  }, [visible])

  return inputRef
}

export function SmartWorkspaceSourceDrawer({
  visible,
  client,
  composer,
  availability,
  page,
  repoId,
  repos,
  linearWorkspaceId,
  jiraSiteId,
  jiraSites = NO_JIRA_SITES,
  sshReady,
  onRepoChange,
  onClose
}: Props) {
  const styles = useThemedStyles(smartWorkspaceSourceDrawerStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const availableModes = useMemo(() => resolveAvailableSmartModes(availability), [availability])
  const [mode, setMode] = useState<SmartNameMode>(() => resolveDefaultSmartMode(availability))
  const [mrStateFilter, setMrStateFilter] = useState<MrStateFilter>('opened')
  // Its own text: a search is not a workspace name until it is chosen as one.
  const [query, setQuery] = useState('')
  const inputRef = useSourceSearchFocus(visible)
  const list = useRef<FlatList<(typeof rows)[number]>>(null)
  // Reseed only on open so a recreated availability object cannot reset the picked mode.
  const [wasVisible, setWasVisible] = useState(visible)
  if (wasVisible !== visible) {
    setWasVisible(visible)
    if (visible) {
      setQuery('')
      setMode(resolveDefaultSmartMode(availability))
    }
  }

  const effectiveMode =
    page?.mode ?? (availableModes.includes(mode) ? mode : (availableModes[0] ?? 'text'))
  // A number or URL identifies the item itself, as in desktop's Add menu.
  const itemType = /^\s*(?:#?\d+\s*$|https?:)/i.test(query) ? undefined : page?.githubType
  const searchQuery = itemType ? `is:${itemType} ${query.trim() || 'is:open'}` : query

  // Keep pasted Jira URLs reachable in Smart mode without repo connection; resolving one issue does not touch repo.
  const jiraUrlIntent = availability.jiraAvailable && isBlockingJiraUrlIntent(effectiveMode, query)
  // Only Linear/Jira search works without repo; other provider/branch searches need connected repo-backed target.
  const searchEnabled =
    visible && (effectiveMode === 'linear' || effectiveMode === 'jira' || jiraUrlIntent || sshReady)

  const {
    rows: results,
    rowsPending,
    loading,
    error,
    needsGitHubRemote,
    emptyHint: modeHint,
    crossRepoPrompt,
    dismissCrossRepoPrompt
  } = useSmartWorkspaceSource({
    client,
    enabled: searchEnabled,
    mode: effectiveMode,
    query: searchQuery,
    repoId,
    githubAvailable: availability.githubAvailable,
    gitlabAvailable: availability.gitlabAvailable,
    linearAvailable: availability.linearAvailable,
    jiraAvailable: availability.jiraAvailable,
    mrStateFilter,
    linearWorkspaceId,
    jiraSiteId,
    jiraSites,
    repos
  })

  const rows = itemType
    ? results.filter((row) => row.kind === 'github' && row.item.type === itemType)
    : results

  function handleSelectRow(row: SourceRow): void {
    switch (row.kind) {
      case 'use-name':
        composer.setName(row.name)
        break
      case 'create-branch':
        composer.handleSmartCreateBranch(row.name)
        break
      case 'github':
        composer.handleSmartGitHubItemSelect(row.item)
        break
      case 'gitlab':
        composer.handleSmartGitLabItemSelect(row.item)
        break
      case 'branch':
        composer.handleSmartBranchSelect(row.refName, row.localBranchName)
        break
      case 'linear':
        composer.handleSmartLinearIssueSelect(row.issue)
        break
      case 'jira':
        composer.handleSmartJiraIssueSelect(row.issue)
        break
    }
    onClose(row.kind === 'use-name' || row.kind === 'create-branch' ? 'name' : 'source')
  }

  // On every tab the field says it takes a name, so Done and Return keep one; a pasted link is not a name.
  function finish(): void {
    const name = query.trim()
    if (!name || (effectiveMode !== 'text' && name.includes('://'))) {
      onClose()
      return
    }
    composer.setName(name)
    onClose('name')
  }

  // A switch lookup can finish after the user replaces the URL or leaves the drawer.
  const activePrompt = useRef(crossRepoPrompt)
  useLayoutEffect(() => {
    activePrompt.current = crossRepoPrompt
    return () => {
      activePrompt.current = null
    }
  }, [crossRepoPrompt])

  async function handleAcceptCrossRepo(): Promise<void> {
    if (!client || !crossRepoPrompt) {
      return
    }
    const { link, matchingRepo } = crossRepoPrompt
    try {
      const item = await lookupGitHubItemByOwnerRepo(
        client,
        matchingRepo.id,
        link.slug,
        link.number,
        link.type
      )
      if (item && activePrompt.current === crossRepoPrompt) {
        onRepoChange(matchingRepo.id)
        composer.handleSmartGitHubItemSelect(item)
        onClose('source')
      }
    } catch {
      if (activePrompt.current === crossRepoPrompt) {
        dismissCrossRepoPrompt()
      }
    }
  }

  const emptyHint = !page?.githubType
    ? modeHint
    : query.trim()
      ? null
      : page.githubType === 'issue'
        ? t('tasks.taskViewOptions.noOpenIssues', 'No open issues')
        : t('tasks.taskViewOptions.noOpenPullRequests', 'No open pull requests')
  const showEmpty =
    !loading && !error && !needsGitHubRemote && effectiveMode !== 'text' && rows.length === 0

  const modeTabs = SMART_MODE_OPTIONS.filter((option: SmartModeOption) =>
    availableModes.includes(option.id)
  )

  return (
    <BottomDrawer
      visible={visible}
      onClose={() => onClose()}
      dragContentToDismiss={false}
      contentScrollable={false}
      fillAvailable
      // Layer above pinned create form so dismiss reveals outer sheet at original height.
      zIndex={1100}
    >
      {/* Fill column ends at keyboard top; non-flex dock stays beside flex results so FlatList cannot clip input. */}
      <View style={styles.root}>
        <View style={styles.header}>
          <SheetHeader
            title={
              page?.title ??
              (availability.textOnly
                ? t('components.smartWorkspaceSourceDrawer.workspaceName', 'Workspace name')
                : t('components.smartWorkspaceSourceDrawer.startFrom', 'Start from'))
            }
            trailing={
              page
                ? { label: t('common.cancel', 'Cancel'), onPress: () => onClose() }
                : { label: t('common.done', 'Done'), onPress: finish }
            }
          />
        </View>

        <RisenSheetRows style={styles.results}>
          {crossRepoPrompt ? (
            <View style={styles.crossRepo}>
              <Text style={styles.crossRepoText}>
                {t(
                  'components.smartWorkspaceSourceDrawer.crossRepoMessage',
                  'This item lives in {{owner}}/{{repo}}.',
                  {
                    owner: crossRepoPrompt.link.slug.owner,
                    repo: crossRepoPrompt.link.slug.repo
                  }
                )}
              </Text>
              <View style={styles.crossRepoActions}>
                <Pressable
                  style={({ pressed }) => [styles.crossRepoDismiss, pressed && pressedStyle]}
                  onPress={dismissCrossRepoPrompt}
                  accessibilityRole="button"
                >
                  <Text style={styles.crossRepoDismissText}>{t('common.cancel', 'Cancel')}</Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [styles.crossRepoSwitch, pressed && pressedStyle]}
                  onPress={() => void handleAcceptCrossRepo()}
                  accessibilityRole="button"
                >
                  <Text style={styles.crossRepoSwitchText}>
                    {t(
                      'components.smartWorkspaceSourceDrawer.switchRepo',
                      'Switch to {{repoName}}',
                      {
                        repoName: crossRepoPrompt.matchingRepo.displayName
                      }
                    )}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {!sshReady &&
          effectiveMode !== 'text' &&
          effectiveMode !== 'linear' &&
          effectiveMode !== 'jira' &&
          !jiraUrlIntent ? (
            <Text style={styles.notice}>
              {t(
                'components.smartWorkspaceSourceDrawer.connectRepository',
                'Connect the repository to search sources.'
              )}
            </Text>
          ) : needsGitHubRemote ? (
            <Text style={styles.notice}>
              {t(
                'components.smartWorkspaceSourceDrawer.gitHubRemoteRequired',
                'This SSH repo needs a GitHub remote to list issues and PRs.'
              )}
            </Text>
          ) : error ? (
            <Text style={styles.errorNotice}>{error}</Text>
          ) : null}

          <FlatList
            ref={list}
            data={rows}
            keyExtractor={(row) => row.value}
            style={[styles.list, rows.length === 0 && styles.listEmpty]}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            {...dragDismissesKeyboard()}
            nestedScrollEnabled
            ItemSeparatorComponent={SourceRowSeparator}
            ListFooterComponent={
              loading ? (
                <View style={styles.loading}>
                  <ActivityIndicator size="small" color={colors.textSecondary} />
                </View>
              ) : showEmpty ? (
                <Text style={styles.empty}>
                  {emptyHint ||
                    t('components.smartWorkspaceSourceDrawer.noResults', 'No results found.')}
                </Text>
              ) : rows.length === 0 && effectiveMode === 'text' ? (
                <Text style={styles.empty}>
                  {t(
                    'components.smartWorkspaceSourceDrawer.typeWorkspaceName',
                    'Type a workspace name in the field below.'
                  )}
                </Text>
              ) : undefined
            }
            renderItem={({ item }) => (
              <SmartWorkspaceSourceRow row={item} onPress={() => handleSelectRow(item)} />
            )}
          />
          <SearchScroll
            key={`${effectiveMode} ${mrStateFilter}`}
            query={query}
            list={list}
            rowsPending={rowsPending}
          />
        </RisenSheetRows>

        <View style={styles.dock}>
          {effectiveMode === 'gitlab' ? (
            <View style={styles.chipRow}>
              {MR_STATE_FILTER_OPTIONS.map((option) => {
                const selected = option.id === mrStateFilter
                return (
                  <Pressable
                    key={option.id}
                    style={({ pressed }) => [
                      styles.chip,
                      selected && styles.chipSelected,
                      pressed && pressedStyle
                    ]}
                    onPress={() => setMrStateFilter(option.id)}
                    accessibilityRole="radio"
                    aria-checked={selected}
                  >
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                      {option.label(t)}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          ) : null}

          {page ? null : (
            <View style={styles.tabRow} accessibilityRole="tablist">
              {modeTabs.map((option) => {
                const selected = option.id === effectiveMode
                const tint = selected ? colors.textPrimary : colors.textSecondary
                return (
                  <Pressable
                    key={option.id}
                    style={({ pressed }) => [
                      styles.tab,
                      selected && styles.tabSelected,
                      pressed && pressedStyle
                    ]}
                    onPress={() => setMode(option.id)}
                    accessibilityRole="tab"
                    aria-selected={selected}
                  >
                    <SmartSourceModeIcon icon={option.icon} color={tint} />
                    <Text style={[styles.tabText, selected && styles.tabTextSelected]}>
                      {option.label(t)}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          )}

          <TextField
            inputRef={inputRef}
            value={query}
            onChangeText={setQuery}
            placeholder={
              page
                ? t('home.start.search', 'Search')
                : t(
                    'components.smartWorkspaceSourceDrawer.searchPlaceholder',
                    'Type a name or search a source'
                  )
            }
            autoCapitalize="none"
            autoCorrect={false}
            // Still request native auto-focus; the delayed ref focus is the reliable path.
            autoFocus
            returnKeyType={page ? 'search' : 'done'}
            onSubmitEditing={page ? undefined : finish}
            blurOnSubmit={false}
          />
        </View>
      </View>
    </BottomDrawer>
  )
}

function SourceRowSeparator() {
  const styles = useThemedStyles(smartWorkspaceSourceDrawerStylesSheet)
  return <View style={styles.separator} />
}
