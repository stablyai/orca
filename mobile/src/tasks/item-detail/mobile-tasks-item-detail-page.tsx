import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isTasksGitHubUpdateRefusal, TasksGitHubUpdateNotice } from './tasks-github-update-notice'
import { ScrollView, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  ChevronLeft,
  Copy,
  Ellipsis,
  ExternalLink,
  RefreshCw,
  Circle,
  CircleCheck,
  CircleMinus,
  CircleX
} from 'lucide-react-native'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { taskItemSendTarget } from '../../bots/send-to-bot/send-task-target'
import { useSendToBotAction } from '../../bots/send-to-bot/use-send-to-bot-action'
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
import { spacing, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { NavBar } from '../../components/nav-bar/NavBar'
import { backButton, NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { TransientToast } from '../../components/feedback/TransientToast'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { Presence } from '../../components/motion/AutoHeight'
import { TaskErrorBanner } from '../screen/task-error-banner'
import { useRefreshHint } from '../../query/refresh-hint'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { GitHubReferenceLinks } from '../../components/markdown/links/GitHubReferenceLinks'
import { useNavRail } from '../../layout/nav-rail'
import { useBackClaim } from '../../navigation/use-back-claim'
import { openExternalLink } from '../../platform/external-links/external-link'
import { classifyCheckOutcome } from '#shared/source-control/checks/provider-check-summary'
import { rowDetail, taskStatusLabel } from './mobile-tasks-item-mapping'
import { taskItemResultKey } from './github-task-identity'
import { useTaskDetail } from './use-open-task-item'
import { useTaskAge } from './use-task-age'
import { useCommentBoxOverKeyboard } from './use-comment-box-over-keyboard'
import { taskExternalOpenLabel } from './mobile-tasks-item-comments'
import { taskItemStateGlyph } from './mobile-tasks-item-state-glyph'
import {
  BAR_BUTTONS_HEIGHT,
  StartWorkspaceBar,
  useStartWorkspaceBarHeight
} from './start-workspace-bar'
import { TaskPageHeading } from './task-page-heading'
import { mobileTasksItemMenuActions } from './mobile-tasks-item-actions'
import {
  MobileTasksItemDetailContent,
  TaskCommentBox,
  type MobileTasksDetailSubpage
} from './mobile-tasks-item-detail-content'

/** What a change to the open item came to; it outlives the page. */
export function TaskItemToast({
  model,
  barButtonsHeight
}: {
  model: ConnectionPresentationModel
  barButtonsHeight: number
}) {
  const barHeight = useStartWorkspaceBarHeight(model.insets.bottom, barButtonsHeight)
  const bottomInset = Math.max(barHeight, model.insets.bottom)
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
  overSubIssues,
  onBarButtonsHeight
}: {
  model: ConnectionPresentationModel
  workspaceCreation: StartWorkspaceActions
  sendToBot: SendTaskToBot
  item: ActionableTaskItem
  /** Null while the list it was picked in stands beside it. */
  onBack: (() => void) | null
  onOpenSubIssue: (child: LinearIssueChild) => void
  hasSubIssueOpen: boolean
  /** The sub-issues list with the page of the one tapped in it pushed over. */
  overSubIssues: (list: ReactNode, onBack: () => void) => ReactNode
  /** Told while this page is the one in front. */
  onBarButtonsHeight: (height: number) => void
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
  const inRail = useNavRail()
  const [buttonsHeight, setButtonsHeight] = useState(BAR_BUTTONS_HEIGHT)
  useEffect(() => {
    if (!hasSubIssueOpen) {
      onBarButtonsHeight(buttonsHeight)
    }
  }, [buttonsHeight, hasSubIssueOpen, onBarButtonsHeight])
  const barHeight = useStartWorkspaceBarHeight(model.insets.bottom, buttonsHeight)
  const { column, lift, onSend, scroll } = useCommentBoxOverKeyboard(barHeight, model.insets.bottom)
  const toastInset = Math.max(barHeight, model.insets.bottom)
  const copyKey = mobileTaskCopyKey(item)
  // Back closes an open checks or sub-issues list before it leaves the item. One already closing counts as left.
  const back = () => {
    if (pager.page && !pager.swipe.current.closing) {
      pager.close()
    } else {
      onBack?.()
    }
    return true
  }
  useBackClaim(onBack || pager.page ? back : null)
  // The list's own line is under this page.
  const offlineLine = <RouteOfflineBanner hasData={detail !== null} asOf={readAt} />
  const main = (
    <SafeAreaView edges={['top']} style={styles.fill}>
      <DetailNavBar
        model={model}
        item={item}
        detail={detail}
        copyKey={copyKey}
        sendToBot={sendToBot}
        onBack={onBack}
      />
      {offlineLine}
      <PageError model={model} item={item} detail={detail} />
      <View style={styles.clip}>
        <View ref={column.ref} style={[styles.fill, column.ride]}>
          <ScrollView
            {...scroll}
            style={styles.fill}
            contentContainerStyle={[
              styles.scroll,
              inRail && lift === 0 && { paddingBottom: model.insets.bottom + spacing.xl }
            ]}
            keyboardShouldPersistTaps="handled"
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
            {detail ? <TaskCommentBox model={model} item={item} onSend={onSend} /> : null}
          </ScrollView>
        </View>
      </View>
      <StartWorkspaceBar
        model={model}
        workspaceCreation={workspaceCreation}
        item={item}
        sendToBot={sendToBot}
        onButtonsHeight={setButtonsHeight}
      />
      <TransientToast
        message={model.copiedLinkKey === copyKey ? t('common.copied', 'Copied') : null}
        bottomInset={toastInset}
        lift={Math.max(0, lift - (toastInset - barHeight))}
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
              onPress={back}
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
      page={pager.page === 'subIssues' ? overSubIssues(subpage, back) : subpage}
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
  sendToBot,
  onBack
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  detail: DetailPayload | null
  copyKey: string
  sendToBot: SendTaskToBot
  onBack: (() => void) | null
}) {
  const t = useMobileTranslation()
  const anchor = useRef(null)
  const [open, setOpen] = useState(false)
  const stateActions = mobileTasksItemMenuActions(model)
  const send = useSendToBotAction(() => sendToBot.open(taskItemSendTarget(item)))
  const sendInMenu = useNavRail() && sendToBot.offered
  // Until there are details the page itself says it is reading them.
  const rereading = detail !== null && model.actionItem?.key === item.key && model.detailLoading
  const showRefreshLine = useRefreshHint(rereading)
  return (
    <>
      <NavBar
        leading={backButton(onBack, t('common.back', 'Back'))}
        title={navTitle(item)}
        subtitle={navSubtitle(item)}
        trailing={
          <>
            {onBack ? null : (
              <NavBarButton
                icon={ExternalLink}
                accessibilityLabel={taskExternalOpenLabel(item, t)}
                onPress={() => void openExternalLink(item.source.url)}
              />
            )}
            <NavBarButton
              ref={anchor}
              icon={Ellipsis}
              accessibilityLabel={t('tasks.itemActions.moreActions', 'More actions')}
              onPress={() => setOpen(true)}
            />
          </>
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
          // Start workspace's own menu takes a hold in the side strip.
          ...(sendInMenu ? [[send]] : []),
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
  const t = useMobileTranslation()
  const updated = useTaskAge(item.updatedAt)
  return (
    <TaskPageHeading
      title={item.title}
      glyph={taskItemStateGlyph(item, colors)}
      status={
        merging ? t('sourceControl.changesHeader.merging', 'Merging') : taskStatusLabel(item, t)
      }
      busy={merging}
      facts={[authorOf(item), updated]}
    />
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
  clip: { flex: 1, overflow: 'hidden' },
  scroll: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  group: { backgroundColor: colors.bgPanel, marginTop: spacing.lg }
}))
