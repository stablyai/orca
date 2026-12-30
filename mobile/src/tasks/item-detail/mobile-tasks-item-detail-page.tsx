import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isTasksGitHubUpdateRefusal, TasksGitHubUpdateNotice } from './tasks-github-update-notice'
import type { ScrollViewInstance } from 'react-native'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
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
import type {
  DetailPayload,
  GitHubDetailCheck,
  LinearIssueChild
} from '../mobile-tasks-provider-detail-types'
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
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { Presence } from '../../components/motion/AutoHeight'
import { TaskErrorBanner } from '../screen/task-error-banner'
import { useRefreshHint } from '../../query/refresh-hint'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { GitHubReferenceLinks } from '../../components/markdown/links/GitHubReferenceLinks'
import { useBackClaim } from '../../navigation/use-back-claim'
import { openExternalLink } from '../../platform/external-links/external-link'
import { classifyCheckOutcome } from '../../../../src/shared/source-control/checks/provider-check-summary'
import { rowDetail, taskStatusLabel } from './mobile-tasks-item-mapping'
import { taskItemResultKey } from './github-task-identity'
import { useTaskDetail } from './use-open-task-item'
import { useTaskAge } from './use-task-age'
import { taskExternalOpenLabel } from './mobile-tasks-item-comments'
import { taskItemStateGlyph } from './mobile-tasks-item-state-glyph'
import { mobileTasksItemMenuActions } from './mobile-tasks-item-actions'
import {
  MobileTasksItemDetailContent,
  TaskCommentBox,
  type MobileTasksDetailSubpage
} from './mobile-tasks-item-detail-content'

const BAR_BUTTON_HEIGHT = 48

/** What a toast clears at the foot of the page. */
function startWorkspaceBarHeight(bottomInset: number): number {
  return spacing.sm + BAR_BUTTON_HEIGHT + Math.max(bottomInset, spacing.md)
}

/** What a change to the open item came to; it outlives the page. */
export function TaskItemToast({ model }: { model: ConnectionPresentationModel }) {
  const bottomInset = startWorkspaceBarHeight(model.insets.bottom)
  const lift = Math.max(0, useKeyboardOcclusion() - bottomInset)
  return (
    <TransientToast
      message={model.itemToast.message}
      action={model.itemToast.action}
      bottomInset={bottomInset}
      lift={lift}
    />
  )
}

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
  switch (item.provider) {
    case 'github':
    case 'gitlab':
      return item.source.repoName
    case 'linear':
      return item.source.team.name
    case 'jira':
      return item.source.project.name || item.source.project.key
  }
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
  onBack,
  onOpenSubIssue,
  hasSubIssueOpen,
  overSubIssues
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  sendToBot: SendTaskToBot
  item: ActionableTaskItem
  onBack: () => void
  onOpenSubIssue: (child: LinearIssueChild) => void
  hasSubIssueOpen: boolean
  /** The sub-issues list with the page of the one tapped in it pushed over. */
  overSubIssues: (list: ReactNode) => ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { detail, readAt } = useTaskDetail(model.hostId, item)
  const pager = useOptionPager<MobileTasksDetailSubpage>()
  // A page that comes back with a sub-issue still open, as after a reconnect.
  const [returning] = useState(hasSubIssueOpen)
  const { show } = pager
  useEffect(() => {
    if (returning) {
      show('subIssues')
    }
  }, [returning, show])
  const keyboard = useKeyboardOcclusion()
  const scroll = useRef<ScrollViewInstance | null>(null)
  // The comment box is the page's only field and sits last, so a rising keyboard scrolls to it.
  const isCovered = useRef(hasSubIssueOpen)
  useLayoutEffect(() => {
    isCovered.current = hasSubIssueOpen
  }, [hasSubIssueOpen])
  useEffect(() => {
    if (keyboard > 0 && !isCovered.current) {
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
  const offlineLine = <RouteOfflineBanner hasData={detail !== null} asOf={readAt} />
  const main = (
    <SafeAreaView edges={['top']} style={styles.fill}>
      <DetailNavBar model={model} item={item} detail={detail} copyKey={copyKey} onBack={onBack} />
      {offlineLine}
      <PageError model={model} item={item} detail={detail} />
      <ScrollView
        ref={scroll}
        style={[styles.fill, keyboard > 0 && { marginBottom: keyboard }]}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <DetailHeading item={item} merging={model.mergingItemKey === taskItemResultKey(item)} />
        <GitHubReferenceLinks url={item.source.url}>
          <MobileTasksItemDetailContent
            model={model}
            item={item}
            detail={detail}
            openSubpage={pager.open}
          />
        </GitHubReferenceLinks>
        {detail ? <TaskCommentBox model={model} item={item} /> : null}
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
        bottomInset={keyboard > 0 ? keyboard : startWorkspaceBarHeight(model.insets.bottom)}
      />
    </SafeAreaView>
  )
  const subpage =
    pager.page === null ? null : (
      <SafeAreaView edges={['top']} style={styles.fill}>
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
        <PageError model={model} item={item} detail={detail} />
        <ScrollView style={styles.fill} contentContainerStyle={styles.scroll}>
          {pager.page === 'checks' ? (
            <ChecksList detail={detail ?? rowDetail(item)} />
          ) : (
            <SubIssueList detail={detail ?? rowDetail(item)} onOpen={onOpenSubIssue} />
          )}
        </ScrollView>
      </SafeAreaView>
    )
  return (
    <OptionPager
      fill
      pager={pager}
      main={main}
      page={pager.page === 'subIssues' ? overSubIssues(subpage) : subpage}
    />
  )
}

// GitHub keeps its own copy path; the rest copy the same URL through the plain clipboard.
function mobileTaskCopyKey(item: ActionableTaskItem): string {
  return item.provider === 'github' ? `task:${item.key}` : `${item.provider}-url:${item.key}`
}

function DetailNavBar({
  model,
  item,
  detail,
  copyKey,
  onBack
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  detail: DetailPayload | null
  copyKey: string
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const anchor = useRef(null)
  const [open, setOpen] = useState(false)
  const stateActions = mobileTasksItemMenuActions(model)
  // Until there are details the page itself says it is reading them.
  const rereading = detail !== null && model.actionItem?.key === item.key && model.detailLoading
  const showRefreshLine = useRefreshHint(rereading)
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
        trailing={
          <NavBarButton
            ref={anchor}
            icon={Ellipsis}
            accessibilityLabel={t('tasks.itemActions.moreActions', 'More actions')}
            onPress={() => setOpen(true)}
          />
        }
        refreshing={showRefreshLine || (rereading && model.detailRefreshing)}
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

// Only what this item's own reads and actions report; the list's failures stay on the list.
function PageError(props: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  detail: DetailPayload | null
}) {
  const { model, item, detail } = props
  const key = taskItemResultKey(item)
  const failure = model.itemFailures.find((candidate) => candidate.key === key)
  // Without details to keep up, the page's body shows this one.
  const rereadError = detail && model.actionItem?.key === item.key ? model.detailError : ''
  return (
    <Presence>
      {isTasksGitHubUpdateRefusal(failure?.text) ? (
        <TasksGitHubUpdateNotice message={failure?.text} model={model} />
      ) : failure ? (
        <TaskErrorBanner error={failure.text} />
      ) : rereadError ? (
        <TaskErrorBanner error={rereadError} onRetry={model.requestDetailRefresh} />
      ) : null}
    </Presence>
  )
}

function DetailHeading({ item, merging }: { item: ActionableTaskItem; merging: boolean }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const glyph = taskItemStateGlyph(item, colors)
  const author = authorOf(item)
  const updated = useTaskAge(item.updatedAt)
  const status = merging
    ? t('sourceControl.changesHeader.merging', 'Merging')
    : taskStatusLabel(item, t)
  return (
    <View style={styles.heading}>
      <Text style={styles.title} accessibilityRole="header">
        {item.title}
      </Text>
      <View style={styles.meta}>
        {merging ? (
          <ActivityIndicator size={14} color={glyph.color} />
        ) : status ? (
          <glyph.icon size={14} color={glyph.color} strokeWidth={2.2} />
        ) : null}
        <Text style={styles.metaText} numberOfLines={1}>
          <Text style={[styles.stateWord, { color: glyph.color }]}>{status}</Text>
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
        disabled={
          !workspace && !(model.workspacesRead && model.taskUiReady && taskStatusLabel(item, t))
        }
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

function ChecksList({ detail }: { detail: DetailPayload }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  if (detail.provider !== 'github') {
    return null
  }
  return (
    <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
      {detail.checks.map((check) => {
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
  detail,
  onOpen
}: {
  detail: DetailPayload
  onOpen: (child: LinearIssueChild) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  if (detail.provider !== 'linear') {
    return null
  }
  return (
    <ListGroup style={styles.group}>
      {detail.children.map((child) => (
        <ListRow
          key={child.id}
          titlePrefix={child.identifier}
          title={child.title}
          navigates
          onPress={() => onOpen(child)}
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
  // Keeps its line while a sub-issue's status is still being read.
  meta: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 18 },
  metaText: { flexShrink: 1, fontSize: 13, color: colors.textSecondary },
  stateWord: { fontWeight: '600' },
  group: { backgroundColor: colors.bgPanel, marginTop: spacing.lg },
  bar: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, backgroundColor: colors.bgBase },
  split: { flexDirection: 'row' }
}))
