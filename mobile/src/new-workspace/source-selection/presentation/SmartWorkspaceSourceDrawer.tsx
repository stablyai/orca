import { useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, StyleSheet, type TextInputInstance } from 'react-native'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { JiraSite, JiraSiteSelection } from '../../../../../src/shared/jira/jira-types'
import {
  isBlockingJiraUrlIntent,
  type SmartWorkspaceSourceRow as SourceRow,
  type SmartNameMode
} from '../../../../../src/shared/new-workspace/smart-workspace-source-results'
import {
  resolveAvailableSmartModes,
  resolveDefaultSmartMode,
  SMART_MODE_OPTIONS,
  type SmartModeAvailabilityInput,
  type SmartModeOption
} from '../mobile-smart-source-modes'
import type { MrStateFilter } from '../mobile-composer-source-types'
import { lookupGitHubItemByOwnerRepo, type PasteRepoCandidate } from '../smart-source-paste-intent'
import { useSmartWorkspaceSource } from '../use-smart-workspace-source'
import type { MobileComposerSource } from '../use-mobile-composer-source'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SmartWorkspaceSourceRow } from './SmartWorkspaceSourceRow'
import { SmartWorkspaceSourceDock } from './SmartWorkspaceSourceDock'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { Button } from '../../../ui/components/Button'
import { Spinner } from '../../../ui/components/Progress'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'
import { runAfterInteractions } from '../../../platform/after-interactions'

// Delay focus like MobileSearchField: native autoFocus may not raise keyboard during drawer animation.
const SOURCE_INPUT_FOCUS_DELAY_MS = 120

type Props = {
  visible: boolean
  client: RpcClient | null
  composer: MobileComposerSource
  availability: SmartModeAvailabilityInput
  repoId: string | null
  repos: readonly PasteRepoCandidate[]
  linearWorkspaceId?: string | null
  jiraSiteId?: JiraSiteSelection | null
  jiraSites?: readonly JiraSite[]
  sshReady: boolean
  onRepoChange: (repoId: string) => void
  onClose: () => void
}

const NO_JIRA_SITES: readonly JiraSite[] = []

export function SmartWorkspaceSourceDrawer({
  visible,
  client,
  composer,
  availability,
  repoId,
  repos,
  linearWorkspaceId,
  jiraSiteId,
  jiraSites = NO_JIRA_SITES,
  sshReady,
  onRepoChange,
  onClose
}: Props) {
  const t = useMobileTranslation()
  const availableModes = useMemo(() => resolveAvailableSmartModes(availability), [availability])
  const [mode, setMode] = useState<SmartNameMode>(() => resolveDefaultSmartMode(availability))
  const [mrStateFilter, setMrStateFilter] = useState<MrStateFilter>('opened')
  const inputRef = useRef<TextInputInstance>(null)
  // Reseed only on open so a recreated availability object cannot reset the picked mode.
  const [wasVisible, setWasVisible] = useState(visible)
  if (wasVisible !== visible) {
    setWasVisible(visible)
    if (visible) {
      setMode(resolveDefaultSmartMode(availability))
    }
  }

  // Focus after opening interactions settle; docked field shares composer.name with form.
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

  const effectiveMode = availableModes.includes(mode) ? mode : (availableModes[0] ?? 'text')

  // Keep pasted Jira URLs reachable in Smart mode without repo connection; resolving one issue does not touch repo.
  const jiraUrlIntent =
    availability.jiraAvailable && isBlockingJiraUrlIntent(effectiveMode, composer.name)
  // Only Linear/Jira search works without repo; other provider/branch searches need connected repo-backed target.
  const searchEnabled =
    visible && (effectiveMode === 'linear' || effectiveMode === 'jira' || jiraUrlIntent || sshReady)

  const {
    rows,
    loading,
    error,
    needsGitHubRemote,
    emptyHint,
    crossRepoPrompt,
    dismissCrossRepoPrompt
  } = useSmartWorkspaceSource({
    client,
    enabled: searchEnabled,
    mode: effectiveMode,
    query: composer.name,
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
    onClose()
  }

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
      if (item) {
        onRepoChange(matchingRepo.id)
        composer.handleSmartGitHubItemSelect(item)
        onClose()
      }
    } catch {
      dismissCrossRepoPrompt()
    }
  }

  const showEmpty =
    !loading && !error && !needsGitHubRemote && effectiveMode !== 'text' && rows.length === 0

  const modeTabs = SMART_MODE_OPTIONS.filter((option: SmartModeOption) =>
    availableModes.includes(option.id)
  )

  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      dragContentToDismiss={false}
      contentScrollable={false}
      fillAvailable
      // Layer above pinned create form so dismiss reveals outer sheet at original height.
      zIndex={1100}
    >
      {/* Fill column ends at keyboard top; non-flex dock stays beside flex results so FlatList cannot clip input. The drawer's 16 inset is undone: the header and rows carry Paper's own. */}
      <View className="-mx-4 min-h-0 flex-1">
        <SheetHeader
          kind="picker"
          title={
            availability.textOnly
              ? t('components.smartWorkspaceSourceDrawer.workspaceName', 'Workspace name')
              : t('components.smartWorkspaceSourceDrawer.startFrom', 'Start from')
          }
          onClose={onClose}
          closeLabel={t('common.done', 'Done')}
        />

        <View className="min-h-0 flex-1 pt-2">
          {crossRepoPrompt ? (
            <View className="mx-4 mb-2 gap-2 rounded-lg bg-card px-4 py-3">
              <Text variant="footnote" tone="muted">
                {t(
                  'components.smartWorkspaceSourceDrawer.crossRepoMessage',
                  'This item lives in {{owner}}/{{repo}}.',
                  {
                    owner: crossRepoPrompt.link.slug.owner,
                    repo: crossRepoPrompt.link.slug.repo
                  }
                )}
              </Text>
              <View className="flex-row justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  label={t('common.cancel', 'Cancel')}
                  onPress={dismissCrossRepoPrompt}
                />
                <Button
                  size="sm"
                  label={t(
                    'components.smartWorkspaceSourceDrawer.switchRepo',
                    'Switch to {{repoName}}',
                    { repoName: crossRepoPrompt.matchingRepo.displayName }
                  )}
                  onPress={() => void handleAcceptCrossRepo()}
                />
              </View>
            </View>
          ) : null}

          {!sshReady &&
          effectiveMode !== 'text' &&
          effectiveMode !== 'linear' &&
          effectiveMode !== 'jira' &&
          !jiraUrlIntent ? (
            <Text variant="footnote" tone="muted" className="px-4 pb-2">
              {t(
                'components.smartWorkspaceSourceDrawer.connectRepository',
                'Connect the repository to search sources.'
              )}
            </Text>
          ) : needsGitHubRemote ? (
            <Text variant="footnote" tone="muted" className="px-4 pb-2">
              {t(
                'components.smartWorkspaceSourceDrawer.gitHubRemoteRequired',
                'This SSH repo needs a GitHub remote to list issues and PRs.'
              )}
            </Text>
          ) : error ? (
            <Text variant="footnote" tone="danger" className="px-4 pb-2">
              {error}
            </Text>
          ) : null}

          <FlatList
            data={rows}
            keyExtractor={(row) => row.value}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="none"
            nestedScrollEnabled
            ItemSeparatorComponent={SourceRowSeparator}
            ListFooterComponent={
              loading ? (
                <View className="items-center py-4">
                  <Spinner />
                </View>
              ) : showEmpty ? (
                <Text variant="footnote" tone="muted" className="px-6 py-4 text-center">
                  {emptyHint ||
                    t('components.smartWorkspaceSourceDrawer.noResults', 'No results found.')}
                </Text>
              ) : rows.length === 0 && effectiveMode === 'text' ? (
                <Text variant="footnote" tone="muted" className="px-6 py-4 text-center">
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
        </View>

        <SmartWorkspaceSourceDock
          composer={composer}
          inputRef={inputRef}
          modes={modeTabs}
          mode={effectiveMode}
          onModeChange={setMode}
          mrStateFilter={mrStateFilter}
          onMrStateFilterChange={setMrStateFilter}
          onSubmit={onClose}
        />
      </View>
    </BottomDrawer>
  )
}

// A hairline inset to the row text: 16 + the 24 leading mark + 12.
function SourceRowSeparator() {
  return <View className="ml-13 bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
}
