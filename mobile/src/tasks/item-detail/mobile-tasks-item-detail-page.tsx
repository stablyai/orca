import { useEffect, useRef, useState } from 'react'
import { isTasksGitHubUpdateRefusal, TasksGitHubUpdateNotice } from './tasks-github-update-notice'
import type { ScrollViewInstance } from 'react-native'
import { ScrollView, Text, View } from 'react-native'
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
import { SendToBotMenuButton } from '../../bots/send-to-bot/SendToBotMenuButton'
import { taskItemSendTarget } from '../../bots/send-to-bot/send-task-target'
import type { SendTaskToBot } from '../../bots/send-to-bot/use-send-task-to-bot'
import type { StartWorkspaceActions } from '../workspace-creation/use-workspace-creation'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubDetailCheck } from '../mobile-tasks-provider-detail-types'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { TransientToast } from '../../components/feedback/TransientToast'
import { MobileErrorLine } from '../../components/feedback/MobileStateView'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { useRefreshHint } from '../../query/refresh-hint'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { stylesSheet as legacyStylesSheet } from '../mobile-tasks-legacy-styles'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { GitHubReferenceLinks } from '../../components/markdown/links/GitHubReferenceLinks'
import { useBackClaim } from '../../navigation/use-back-claim'
import { openExternalLink } from '../../platform/external-links/external-link'
import { classifyCheckOutcome } from '../../../../src/shared/source-control/checks/provider-check-summary'
import { taskStatusLabel } from './mobile-tasks-item-mapping'
import { taskItemResultKey } from './github-task-identity'
import { useTaskAge } from './use-task-age'
import { taskExternalOpenLabel } from './mobile-tasks-item-comments'
import { taskItemStateGlyph } from './mobile-tasks-item-state-glyph'
import { mobileTasksItemMenuActions } from './mobile-tasks-item-actions'
import {
  MobileTasksItemDetailContent,
  type MobileTasksDetailSubpage
} from './mobile-tasks-item-detail-content'

// SheetPrimaryButton's height, for the toast to clear the Start workspace bar.
const BAR_BUTTON_HEIGHT = 48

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
  workspaceCreation,
  sendToBot,
  item,
  onBack
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  sendToBot: SendTaskToBot
  item: ActionableTaskItem
  onBack: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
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
  // The list's own line is under this page.
  const offlineLine = (
    <RouteOfflineBanner hasData={model.shownDetail !== null} asOf={model.shownDetail?.readAt} />
  )
  const main = (
    <View style={styles.fill}>
      <DetailNavBar model={model} item={item} copyKey={copyKey} onBack={onBack} />
      {offlineLine}
      <PageError model={model} item={item} />
      <ScrollView
        ref={scroll}
        style={[styles.fill, keyboard > 0 && { marginBottom: keyboard }]}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <DetailHeading item={item} />
        <GitHubReferenceLinks url={item.source.url}>
          <MobileTasksItemDetailContent model={model} openSubpage={pager.open} />
        </GitHubReferenceLinks>
      </ScrollView>
      {keyboard > 0 ? null : (
        <StartWorkspaceBar
          model={model}
          workspaceCreation={workspaceCreation}
          item={item}
          sendToBot={sendToBot}
        />
      )}
      <TransientToast
        message={model.copiedLinkKey === copyKey ? t('common.copied', 'Copied') : null}
        bottomInset={
          keyboard > 0
            ? keyboard
            : spacing.sm + BAR_BUTTON_HEIGHT + Math.max(model.insets.bottom, spacing.md)
        }
      />
    </View>
  )
  const page =
    pager.page === null ? null : (
      <View style={styles.fill}>
        <NavBar
          leading={
            <NavBarButton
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
        {offlineLine}
        <PageError model={model} item={item} />
        <ScrollView style={styles.fill} contentContainerStyle={styles.scroll}>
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
  const anchor = useRef(null)
  const [open, setOpen] = useState(false)
  const stateActions = mobileTasksItemMenuActions(model)
  const refreshing = useRefreshHint(model.shownDetail !== null && model.detailLoading)
  return (
    <>
      <NavBar
        leading={
          <NavBarButton
            icon={ChevronLeft}
            onPress={onBack}
            accessibilityLabel={t('common.back', 'Back')}
          />
        }
        title={navTitle(item)}
        subtitle={navSubtitle(item)}
        refreshing={refreshing}
        trailing={
          <NavBarButton
            ref={anchor}
            icon={Ellipsis}
            accessibilityLabel={t('tasks.itemActions.moreActions', 'More actions')}
            onPress={() => setOpen(true)}
          />
        }
      />
      <PullDownMenu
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
                  ? void model.copyTaskLink(copyKey, item.source.url, item)
                  : void model.copyTextToClipboard(copyKey, item.source.url, item)
            },
            {
              label: taskExternalOpenLabel(item, t),
              icon: ExternalLink,
              onPress: () => void openExternalLink(item.source.url)
            },
            {
              label: t('common.refresh', 'Refresh'),
              icon: RefreshCw,
              disabled: model.detailLoading || !model.taskUiReady,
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
function PageError(props: { model: ConnectionPresentationModel; item: ActionableTaskItem }) {
  const { model, item } = props
  const legacyStyles = useThemedStyles(legacyStylesSheet)
  const key = taskItemResultKey(item)
  const failure = model.itemFailures.find((candidate) => candidate.key === key)
  const error = failure ? failure.text : model.error
  return isTasksGitHubUpdateRefusal(error) ? (
    <TasksGitHubUpdateNotice message={error} model={model} />
  ) : failure || error ? (
    <View style={legacyStyles.errorBanner}>
      <MobileErrorLine error={error} style={legacyStyles.errorText} />
    </View>
  ) : null
}

function DetailHeading({ item }: { item: ActionableTaskItem }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const glyph = taskItemStateGlyph(item, colors)
  const author = authorOf(item)
  const updated = useTaskAge(item.updatedAt)
  return (
    <View style={styles.heading}>
      <Text style={styles.title} accessibilityRole="header">
        {item.title}
      </Text>
      <View style={styles.meta}>
        <glyph.icon size={14} color={glyph.color} strokeWidth={2.2} />
        <Text style={styles.metaText} numberOfLines={1}>
          <Text style={[styles.stateWord, { color: glyph.color }]}>{taskStatusLabel(item, t)}</Text>
          {[author, updated].filter(Boolean).map((part) => ` · ${part}`)}
        </Text>
      </View>
    </View>
  )
}

function StartWorkspaceBar({
  model,
  workspaceCreation,
  item,
  sendToBot
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  item: ActionableTaskItem
  sendToBot: SendTaskToBot
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { insets } = model
  const { creatingKey, startWorkspaceFor } = workspaceCreation
  const workspace = model.workspaceFor(item)
  const inset = { paddingBottom: Math.max(insets.bottom, spacing.md) }
  const send = () => sendToBot.open(taskItemSendTarget(item))
  return (
    <View style={[styles.bar, inset, sendToBot.offered && styles.split]}>
      <SheetPrimaryButton
        label={
          workspace
            ? t('tasks.itemActions.openWorkspace', 'Open workspace')
            : t('tasks.itemActions.startWorkspace', 'Start workspace')
        }
        icon={GitBranch}
        busy={creatingKey === item.key}
        disabled={!workspace && !(model.workspacesRead && model.taskUiReady)}
        testID="mobile-tasks-start-workspace"
        attachedEnd={sendToBot.offered}
        onPress={() => (workspace ? model.openTaskWorkspace(workspace) : startWorkspaceFor(item))}
      />
      {sendToBot.offered ? <SendToBotMenuButton attachedTo="button" onSend={send} /> : null}
    </View>
  )
}

// The shared classifier, so an approval-waiting run reads as pending and a startup failure as failed.
function checkLook(check: GitHubDetailCheck, t: Translate, colors: MobilePalette) {
  const outcome = classifyCheckOutcome(check)
  if (outcome === 'failed') {
    return {
      Icon: CircleX,
      color: colors.statusRed,
      word: t('tasks.itemDetailPage.checkFailed', 'Failed')
    }
  }
  if (outcome === 'pending') {
    return {
      Icon: Circle,
      color: colors.textMuted,
      word: t('tasks.itemDetailPage.checkPending', 'Pending')
    }
  }
  // Skipped counts as passing for merge, but the row says what happened.
  if (check.conclusion === 'skipped') {
    return {
      Icon: CircleMinus,
      color: colors.textMuted,
      word: t('tasks.itemDetailPage.checkSkipped', 'Skipped')
    }
  }
  return outcome === 'passed'
    ? {
        Icon: CircleCheck,
        color: colors.statusGreen,
        word: t('tasks.itemDetailPage.checkPassed', 'Passed')
      }
    : {
        Icon: CircleMinus,
        color: colors.textMuted,
        word: t('tasks.itemDetailPage.checkNeutral', 'Neutral')
      }
}

function ChecksList({ model }: { model: ConnectionPresentationModel }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const payload = model.shownDetail?.payload
  if (payload?.provider !== 'github') {
    return null
  }
  return (
    <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
      {payload.checks.map((check) => {
        const { Icon, color, word } = checkLook(check, t, colors)
        const url = check.url
        return (
          <ListRow
            key={`${check.name}:${check.status}:${url ?? ''}`}
            leading={<Icon size={18} strokeWidth={2} color={color} />}
            title={check.name}
            value={word}
            onPress={url ? () => void openExternalLink(url) : undefined}
          />
        )
      })}
    </ListGroup>
  )
}

function SubIssueList({
  model,
  item
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
}) {
  const styles = useThemedStyles(stylesSheet)
  const payload = model.shownDetail?.payload
  if (payload?.provider !== 'linear' || item.provider !== 'linear') {
    return null
  }
  return (
    <ListGroup style={styles.group}>
      {payload.children.map((child) => (
        <ListRow
          key={child.id}
          titlePrefix={child.identifier}
          title={child.title}
          navigates
          disabled={model.mutatingStatus || !model.taskUiReady}
          onPress={() => void model.openLinearSubIssue(child, item)}
        />
      ))}
    </ListGroup>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1, backgroundColor: colors.bgBase },
  scroll: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  // The scroll already insets 16, so the title sits at x=16 like the PR and commit titles.
  heading: { paddingTop: spacing.md, gap: spacing.xsm },
  title: { ...type.detailTitle, color: colors.textPrimary },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  metaText: { flexShrink: 1, fontSize: 13, color: colors.textSecondary },
  stateWord: { fontWeight: '600' },
  group: { backgroundColor: colors.bgPanel, marginTop: spacing.lg },
  bar: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, backgroundColor: colors.bgBase },
  split: { flexDirection: 'row' }
}))
