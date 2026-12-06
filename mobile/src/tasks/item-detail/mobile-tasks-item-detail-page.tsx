import { useEffect, useRef, useState } from 'react'
import { isTasksGitHubUpdateRefusal, TasksGitHubUpdateNotice } from './mobile-tasks-error-text'
import { StyleSheet, type HostInstance, type ScrollViewInstance } from 'react-native'
import {
  ChevronLeft,
  Copy,
  Ellipsis,
  ExternalLink,
  GitBranch,
  RefreshCw,
  Circle,
  CircleCheck,
  CircleMinus,
  CircleX
} from 'lucide-react-native'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubDetailCheck } from '../mobile-tasks-provider-detail-types'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { NavBar } from '../../components/nav-bar/NavBar'
import { TransientToast } from '../../components/feedback/TransientToast'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { ScrollView, View } from '../../ui/primitives'
import { Icon, type UiIcon } from '../../ui/icon'
import type { UiColors } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { Text } from '../../ui/components/Text'
import { Banner } from '../../ui/components/Banner'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Menu } from '../../ui/components/Menu'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { useBackClaim } from '../../navigation/use-back-claim'
import { openExternalLink } from '../../platform/external-links/external-link'
import { classifyCheckOutcome } from '../../../../src/shared/source-control/checks/provider-check-summary'
import { formatUpdatedAt } from './mobile-tasks-item-mapping'
import { taskExternalOpenLabel } from './mobile-tasks-item-comments'
import { taskItemStateGlyph } from './mobile-tasks-item-state-glyph'
import { mobileTasksItemMenuActions } from './mobile-tasks-item-actions'
import {
  MobileTasksItemDetailContent,
  type MobileTasksDetailSubpage
} from './mobile-tasks-item-detail-content'

// The bottom toolbar's row (8 above a 44 button), for the toast to clear the Start workspace bar.
const BAR_ROW_HEIGHT = 52

function navTitle(item: ActionableTaskItem): string {
  switch (item.provider) {
    case 'github':
      return `#${item.source.number}`
    case 'gitlab':
      return `${item.source.type === 'mr' ? '!' : '#'}${item.source.number}`
    case 'linear':
      return item.source.identifier
    case 'jira':
      return item.source.key
  }
}

function navSubtitle(item: ActionableTaskItem): string {
  return item.provider === 'github' || item.provider === 'gitlab'
    ? item.source.repoName
    : item.subtitle
}

function authorOf(item: ActionableTaskItem): string | null {
  return item.provider === 'github' || item.provider === 'gitlab' ? item.source.author : null
}

/** One issue or PR as a page pushed over the list: facts, description, discussion, and Start workspace at the foot. */
export function MobileTasksItemDetailPage({
  model,
  item,
  onBack
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const pager = useOptionPager<MobileTasksDetailSubpage>()
  const keyboard = useKeyboardOcclusion()
  const scroll = useRef<ScrollViewInstance | null>(null)
  // The comment box is the page's only field and sits last, so a rising keyboard scrolls to it.
  useEffect(() => {
    if (keyboard > 0) {
      scroll.current?.scrollToEnd({ animated: true })
    }
  }, [keyboard])
  const copyKey = mobileTaskCopyKey(item)
  // Back closes an open checks or sub-issues list before it leaves the item.
  useBackClaim(() => {
    if (pager.page) {
      pager.close()
    } else {
      onBack()
    }
    return true
  })
  const main = (
    <View className="flex-1 bg-background">
      <DetailNavBar model={model} item={item} copyKey={copyKey} onBack={onBack} />
      <PageError model={model} />
      <ScrollView
        ref={scroll}
        className="flex-1 bg-background"
        style={keyboard > 0 ? { marginBottom: keyboard } : undefined}
        contentContainerClassName="pb-6"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <DetailHeading item={item} />
        <MobileTasksItemDetailContent model={model} openSubpage={pager.open} />
      </ScrollView>
      {keyboard > 0 ? null : <StartWorkspaceBar model={model} item={item} />}
      <TransientToast
        message={model.copiedLinkKey === copyKey ? t('common.copied', 'Copied') : null}
        bottomInset={
          keyboard > 0 ? keyboard : BAR_ROW_HEIGHT + 8 + Math.max(model.insets.bottom, 12)
        }
      />
    </View>
  )
  const page =
    pager.page === null ? null : (
      <View className="flex-1 bg-background">
        <NavBar
          leading={
            <IconButton
              icon={ChevronLeft}
              onPress={pager.close}
              accessibilityLabel={t('common.back', 'Back')}
            />
          }
          title={
            pager.page === 'checks'
              ? t('tasks.itemDetailContent.checks', 'Checks')
              : t('tasks.itemDetailContent.subIssues', 'Sub-issues')
          }
          subtitle={navTitle(item)}
        />
        <PageError model={model} />
        <ScrollView className="flex-1 bg-background" contentContainerClassName="pb-6">
          {pager.page === 'checks' ? (
            <ChecksList model={model} />
          ) : (
            <SubIssueList model={model} item={item} />
          )}
        </ScrollView>
      </View>
    )
  return (
    // The screen's safe area already pads the top, as it does for the list under this page.
    <OptionPager fill pager={pager} main={main} page={page} />
  )
}

// GitHub keeps its own copy path; the rest copy the same URL through the plain clipboard.
function mobileTaskCopyKey(item: ActionableTaskItem): string {
  return item.provider === 'github' ? `task:${item.key}` : `${item.provider}-url:${item.key}`
}

function DetailNavBar({
  model,
  item,
  copyKey,
  onBack
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  copyKey: string
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const anchor = useRef<HostInstance | null>(null)
  const [open, setOpen] = useState(false)
  const stateActions = mobileTasksItemMenuActions(model)
  return (
    <>
      <NavBar
        leading={
          <IconButton
            icon={ChevronLeft}
            onPress={onBack}
            accessibilityLabel={t('common.back', 'Back')}
          />
        }
        title={navTitle(item)}
        subtitle={navSubtitle(item)}
        trailing={
          <View ref={anchor} collapsable={false}>
            <IconButton
              icon={Ellipsis}
              accessibilityLabel={t('tasks.itemActions.moreActions', 'More actions')}
              onPress={() => setOpen(true)}
            />
          </View>
        }
      />
      <Menu
        visible={open}
        anchorRef={anchor}
        onClose={() => setOpen(false)}
        groups={[
          [
            {
              label: t('tasks.itemActions.copyLink', 'Copy link'),
              icon: Copy,
              onPress: () =>
                item.provider === 'github'
                  ? void model.copyTaskLink(copyKey, item.source.url)
                  : void model.copyTextToClipboard(copyKey, item.source.url)
            },
            {
              label: taskExternalOpenLabel(item),
              icon: ExternalLink,
              onPress: () => void openExternalLink(item.source.url)
            },
            {
              label: t('common.refresh', 'Refresh'),
              icon: RefreshCw,
              disabled: model.detailLoading,
              onPress: model.requestDetailRefresh
            }
          ],
          // These open a confirm or picker sheet, so the menu's own modal must be gone first.
          ...(stateActions.length > 0
            ? [stateActions.map((action) => ({ ...action, closeBeforePress: true }))]
            : [])
        ]}
      />
    </>
  )
}

// The list's banner is under this page; what this page's actions report shows here.
function PageError({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  return isTasksGitHubUpdateRefusal(model.error) ? (
    <TasksGitHubUpdateNotice message={model.error} model={model} />
  ) : model.error ? (
    <Banner tone="danger" title={describeLoadError(model.error, t).message} className="mx-4 mb-2" />
  ) : null
}

function DetailHeading({ item }: { item: ActionableTaskItem }) {
  const colors = useMobileColors()
  const glyph = taskItemStateGlyph(item, colors)
  const author = authorOf(item)
  const updated = formatUpdatedAt(item.updatedAt)
  return (
    <View className="gap-0.5 px-4 pt-4 pb-2">
      <Text variant="title" accessibilityRole="header">
        {item.title}
      </Text>
      <View className="flex-row items-center gap-1.5">
        {/* The state's own colour, as on the list row's glyph. */}
        <Icon icon={glyph.icon} size={16} color={glyph.color} />
        <Text variant="subhead" tone="muted" numberOfLines={1} className="shrink">
          <Text variant="subhead" weight="semibold" tone="inherit" style={{ color: glyph.color }}>
            {item.status}
          </Text>
          {[author, updated].filter(Boolean).map((part) => ` · ${part}`)}
        </Text>
      </View>
    </View>
  )
}

function StartWorkspaceBar({
  model,
  item
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
}) {
  const t = useMobileTranslation()
  const { creatingKey, insets, openWorkspaceCreate, setWorkspaceRepoPickerItem, workspaceRepos } =
    model
  // Paper's BottomToolbar row, with the button's own spinner while the workspace starts.
  return (
    <View className="bg-background" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      <View className="flex-row items-center pt-2 pr-4 pl-1">
        <View className="flex-1" />
        <Button
          label={t('tasks.itemActions.startWorkspace', 'Start workspace')}
          icon={GitBranch}
          loading={creatingKey === item.key}
          testID="mobile-tasks-start-workspace"
          onPress={() => {
            // Jira and Linear are not repo-scoped; ask for the target repo instead of choosing the first.
            if (
              (item.provider === 'linear' || item.provider === 'jira') &&
              workspaceRepos.length > 1
            ) {
              setWorkspaceRepoPickerItem(item)
              return
            }
            openWorkspaceCreate(item)
          }}
        />
      </View>
    </View>
  )
}

// The shared classifier, so an approval-waiting run reads as pending and a startup failure as failed.
function checkLook(
  check: GitHubDetailCheck,
  t: Translate,
  colors: UiColors
): { icon: UiIcon; color: string; word: string } {
  const outcome = classifyCheckOutcome(check)
  if (outcome === 'failed') {
    return {
      icon: CircleX,
      color: colors.dangerText,
      word: t('tasks.itemDetailPage.checkFailed', 'Failed')
    }
  }
  if (outcome === 'pending') {
    return {
      icon: Circle,
      color: colors.mutedForeground,
      word: t('tasks.itemDetailPage.checkPending', 'Pending')
    }
  }
  // Skipped counts as passing for merge, but the row says what happened.
  if (check.conclusion === 'skipped') {
    return {
      icon: CircleMinus,
      color: colors.mutedForeground,
      word: t('tasks.itemDetailPage.checkSkipped', 'Skipped')
    }
  }
  return outcome === 'passed'
    ? {
        icon: CircleCheck,
        color: colors.successText,
        word: t('tasks.itemDetailPage.checkPassed', 'Passed')
      }
    : {
        icon: CircleMinus,
        color: colors.mutedForeground,
        word: t('tasks.itemDetailPage.checkNeutral', 'Neutral')
      }
}

function ChecksList({ model }: { model: ConnectionPresentationModel }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const payload = model.detailPayload
  if (payload?.provider !== 'github') {
    return null
  }
  return (
    <ListSection variant="plain" className="pt-4">
      {payload.checks.map((check) => {
        const { icon, color, word } = checkLook(check, t, colors)
        const url = check.url
        return (
          <ListRow
            key={`${check.name}:${check.status}:${url ?? ''}`}
            leading={{
              kind: 'custom',
              width: 24,
              node: <Icon icon={icon} size={20} color={color} />
            }}
            title={check.name}
            value={word}
            onPress={url ? () => void openExternalLink(url) : undefined}
          />
        )
      })}
    </ListSection>
  )
}

function SubIssueList({
  model,
  item
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
}) {
  const payload = model.detailPayload
  if (payload?.provider !== 'linear' || item.provider !== 'linear') {
    return null
  }
  return (
    <ListSection variant="plain" className="pt-4">
      {payload.children.map((child) => (
        <ListRow
          key={child.id}
          title={child.title}
          subtitle={child.identifier}
          navigates
          disabled={model.mutatingStatus}
          onPress={() => void model.openLinearSubIssue(child, item.key, item.source.workspaceId)}
        />
      ))}
    </ListSection>
  )
}
