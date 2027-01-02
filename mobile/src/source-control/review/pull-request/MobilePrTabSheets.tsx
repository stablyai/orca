import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Text, View } from 'react-native'
import { GitMerge } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { GitHubPRMergeMethod, PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { projectPRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import { KeyedBottomDrawer } from '../../../components/bottom-drawer/keyed-bottom-drawer'
import { ReadFirst } from '../../../components/bottom-drawer/ReadFirst'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { presentPrMerge } from './actions/pr-actions-state'
import { PrCreateSheet } from './sheets/PrCreateSheet'
import { PrReviewersSheet } from './sheets/PrReviewersSheet'
import { MobileLinkPrForm } from './sheets/MobileLinkPrForm'
import { livePrDetails, readyPrData, type MobilePrTab } from './use-mobile-pr-tab'
import { patchPrSummary, prQueryKeys } from './mobile-pr-queries'
import type { PrTabSheetRequest } from './pr-tab-requests'
import { prSheetStylesSheet } from './pr-tab-styles'
import { FieldTextInput } from '../../../components/composer-input/FieldTextInput'
import { draftTextHash, workspaceDraftRowKey } from '../../../drafts/durable-draft-rows'
import { useDurableDraftField } from '../../../drafts/durable-draft-fields'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { useThemedStyles } from '../../../theme/themed-styles'
import { formatReviewNumber } from './mobile-gitlab-mr-adapter'

// Sheets for the PR tab's decisions; one Modal swaps between them so iOS never stacks presentations.
export function MobilePrTabSheets({ tab }: { tab: MobilePrTab }) {
  const t = useMobileTranslation()
  const [linkingRequestId, setLinkingRequestId] = useState<number | null>(null)
  const [linkingDirty, setLinkingDirty] = useState(false)
  const linkingPr =
    linkingRequestId !== null &&
    tab.sheetRequest?.kind === 'linkPr' &&
    tab.sheetRequest.id === linkingRequestId
  return (
    <>
      <KeyedBottomDrawer
        sheet={tab.sheetRequest}
        // Each opened request is its own presentation, so a PR switch never refreshes one sheet into another PR's.
        sheetKey={(request: PrTabSheetRequest) => `${request.kind}\u0000${request.id}`}
        onClose={tab.closeSheet}
        onAfterClose={tab.onSheetAfterClose}
        dismissible={!tab.creatingPr && !linkingPr && !linkingDirty}
        dragContentToDismiss={false}
      >
        {(request) => {
          // An outgoing request whose PR departed renders nothing; it never sees the new PR's actions.
          if (!tab.sheetInScope(request)) {
            return null
          }
          switch (request.kind) {
            case 'merge':
              return <PrMergeSheet tab={tab} request={request} />
            case 'reviewers':
              return <PrReviewersSheet tab={tab} request={request} />
            case 'editTitle':
              return <PrEditTextSheet tab={tab} request={request} field="title" />
            case 'editDescription':
              return <PrEditTextSheet tab={tab} request={request} field="body" />
            case 'linkPr':
              return (
                <MobileLinkPrForm
                  client={tab.client}
                  worktreeId={tab.worktreeId}
                  provider={tab.provider}
                  onCancel={tab.closeSheet}
                  onDirtyChange={setLinkingDirty}
                  onSubmittingChange={(submitting) =>
                    setLinkingRequestId((current) =>
                      submitting ? request.id : current === request.id ? null : current
                    )
                  }
                  onLinked={() => {
                    tab.closeSheetIf(request)
                    tab.refetch()
                  }}
                />
              )
            case 'createPr':
              return <PrCreateSheet tab={tab} />
          }
        }}
      </KeyedBottomDrawer>
      <PrTabConfirm tab={tab} t={t} />
    </>
  )
}

function mergeMethodCopy(
  method: GitHubPRMergeMethod,
  base: string | null,
  t: Translate
): { title: string; subtitle: string } {
  switch (method) {
    case 'squash':
      return {
        title: t('pullRequest.prActionsState.methodSquash', 'Squash and merge'),
        subtitle: base
          ? t('pullRequest.mergeSheet.squashDetail', 'One commit on {{base}}', { base })
          : t('pullRequest.mergeSheet.squashDetailNoBase', 'One commit')
      }
    case 'merge':
      return {
        title: t('pullRequest.prActionsState.methodMerge', 'Create merge commit'),
        subtitle: t('pullRequest.mergeSheet.mergeDetail', 'Keeps every commit')
      }
    case 'rebase':
      return {
        title: t('pullRequest.prActionsState.methodRebase', 'Rebase and merge'),
        subtitle: base
          ? t('pullRequest.mergeSheet.rebaseDetail', 'Replays each commit onto {{base}}', { base })
          : t('pullRequest.mergeSheet.rebaseDetailNoBase', 'Replays each commit')
      }
  }
}

// Lists only the methods the repo allows, starting on its default; mobile used to merge with the default only.
function PrMergeSheet({ tab, request }: { tab: MobilePrTab; request: PrTabSheetRequest }) {
  const sheetStyles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const data = readyPrData(tab)
  const settings = data?.pr.mergeMethodSettings ?? null
  const { defaultMethod, methods } = resolveGitHubPRMergeMethods(settings)
  const [method, setMethod] = useState<GitHubPRMergeMethod>(defaultMethod)
  const [methodChosen, setMethodChosen] = useState(false)
  // Merge the head the sheet opened on; a push read while it is up must not be merged unseen.
  const [reviewedHeadSha] = useState(data?.pr.headSha ?? null)
  const [submitted, setSubmitted] = useState(false)
  // While it merges and as it closes, the sheet keeps the PR as it was tapped, so success never reads as "already merged".
  const [merging, setMerging] = useState<PRInfo | null>(null)
  const queryClient = useQueryClient()
  // Its reply was lost, and the pull request read since says it went through.
  const landed = submitted && merging === null && data?.pr.state === 'merged'
  const { actions, closeSheetIf } = tab
  const { clearError } = actions
  useEffect(() => {
    if (landed) {
      clearError()
      closeSheetIf(request)
    }
  }, [clearError, closeSheetIf, landed, request])
  if (!data) {
    return null
  }
  const pr = merging ?? data.pr
  const provider = data.provider ?? 'github'
  // Never a guess: an older host may not name it.
  const base = pr.stack?.baseRefName || pr.mergeTargetRefName || pr.baseRefName || null
  const merge = presentPrMerge(
    { ...pr, state: tab.actions.resolveState(pr.state) },
    method,
    t,
    provider
  )
  const busy = merging !== null || tab.actions.isBusy({ kind: 'merge' })
  const run = async () => {
    // A click from an outgoing presentation sends nothing.
    if (!tab.ownsSheet(request)) {
      return
    }
    setSubmitted(true)
    setMerging(pr)
    const { summaryKey } = prQueryKeys(tab.queries)
    const onDone = (queued: boolean) => {
      // A merge queue and GitLab can say yes before the merge lands, so there the reread says when.
      if (queued || provider !== 'github' || pr.mergeQueueRequired === true) {
        return
      }
      if (summaryKey) {
        patchPrSummary(queryClient, summaryKey, (current) =>
          current.number === pr.number
            ? projectPRCheckOwner(current, { ...current, state: 'merged' })
            : current
        )
      }
      tab.closeSheetIf(request)
    }
    if (await tab.actions.merge(method, reviewedHeadSha, onDone, base, methodChosen)) {
      tab.closeSheetIf(request)
    } else {
      setMerging(null)
    }
  }
  return (
    <View>
      <SheetHeader
        title={
          provider === 'gitlab'
            ? t('pullRequest.mergeSheet.titleMr', 'Merge !{{number}}', { number: pr.number })
            : t('pullRequest.mergeSheet.title', 'Merge #{{number}}', { number: pr.number })
        }
        subtitle={
          base
            ? t('pullRequest.mergeSheet.subtitle', 'Into {{base}}', { base })
            : provider === 'gitlab'
              ? t(
                  'pullRequest.mergeSheet.subtitleMrNoBase',
                  "Into the merge request's target branch"
                )
              : t('pullRequest.mergeSheet.subtitleNoBase', "Into the pull request's target branch")
        }
        trailing={{ label: t('common.cancel', 'Cancel'), symbol: 'close', onPress: tab.closeSheet }}
      />
      <View style={sheetStyles.body}>
        <ListGroup>
          {methods.map((value) => {
            const copy = mergeMethodCopy(value, base, t)
            return (
              <ListRow
                key={value}
                title={copy.title}
                subtitle={copy.subtitle}
                selected={value === method}
                accessibilityRole="radio"
                onPress={() => {
                  setMethod(value)
                  setMethodChosen(true)
                }}
                disabled={busy}
              />
            )
          })}
        </ListGroup>
        {pr.stack ? <Text style={sheetStyles.note}>{merge.confirmMessage}</Text> : null}
        {submitted && tab.actions.error ? (
          <Text style={sheetStyles.error}>{tab.actions.error}</Text>
        ) : !merge.enabled && merge.hint ? (
          <Text style={sheetStyles.note}>{merge.hint}</Text>
        ) : null}
        <ReadFirst>
          <SheetPrimaryButton
            tone="merge"
            icon={GitMerge}
            label={merge.label}
            busy={busy}
            disabled={!merge.enabled}
            onPress={() => void run()}
          />
        </ReadFirst>
      </View>
    </View>
  )
}

function PrEditTextSheet({
  tab,
  request,
  field
}: {
  tab: MobilePrTab
  request: PrTabSheetRequest
  field: 'title' | 'body'
}) {
  const sheetStyles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const data = readyPrData(tab)
  const details = livePrDetails(data?.details ?? null)
  const current =
    field === 'title' ? (details?.item.title ?? data?.pr.title ?? '') : (details?.body ?? '')
  const resource = request.scope.resource
  // An unsaved edit waits through Cancel and the app being killed, with the PR text it was typed against.
  const keptKey = resource
    ? workspaceDraftRowKey(
        'prEdit',
        { hostId: tab.hostId, executionHost, worktreeId: tab.worktreeId },
        `${resource}:${field}`
      )
    : null
  const [keptAgainst, setKeptAgainst] = useDurableDraftField(keptKey, 'against')
  const [keptText, setKeptText] = useDurableDraftField(keptKey, 'text')
  // An edit typed against text the PR still has comes back; once the PR text changes it would revert someone's edit.
  const [base] = useState(current)
  // A fingerprint, never empty, so an emptied PR description still marks an edit (an empty field is no field).
  const [against] = useState(() => draftTextHash(base))
  const draft = keptAgainst === against ? keptText : base
  const setDraft = (text: string) => {
    const edited = text !== base
    setKeptText(edited ? text : '')
    setKeptAgainst(edited ? against : '')
  }
  const { textAction } = tab
  const save = async () => {
    if (!tab.ownsSheet(request)) {
      return
    }
    const sent = draft
    if (await textAction.save(field, sent, current, base)) {
      // Only the saved edit; one typed since in a reopened sheet stays.
      let saved = false
      setKeptText((text) => {
        saved = text === sent
        return saved ? '' : text
      })
      if (saved) {
        setKeptAgainst('')
      }
      tab.closeSheetIf(request)
    }
  }
  const cancel = () => {
    textAction.clearError()
    tab.closeSheet()
  }
  return (
    <View>
      <SheetHeader
        title={
          field === 'title'
            ? t('pullRequest.editSheet.title', 'Edit title')
            : t('pullRequest.editSheet.description', 'Edit description')
        }
        subtitle={data ? formatReviewNumber(data.provider ?? 'github', data.pr.number) : undefined}
        leading={{ label: t('common.cancel', 'Cancel'), symbol: 'close', onPress: cancel }}
        trailing={{
          label: t('common.save', 'Save'),
          symbol: 'check',
          onPress: () => void save(),
          busy: textAction.saving,
          disabled: field === 'title' && draft.trim().length === 0
        }}
      />
      <View style={sheetStyles.body}>
        <FieldTextInput
          value={draft}
          onChangeText={(value) => {
            textAction.touch()
            setDraft(value)
          }}
          editable={!textAction.saving}
          autoFocus
          multiline={field === 'body'}
          style={[sheetStyles.field, field === 'body' && sheetStyles.multiline]}
        />
        {textAction.error ? <Text style={sheetStyles.error}>{textAction.error}</Text> : null}
      </View>
    </View>
  )
}

function PrTabConfirm({ tab, t }: { tab: MobilePrTab; t: Translate }) {
  const number = tab.state.kind === 'ready' ? tab.state.data.pr.number : 0
  const isGitLab = tab.state.kind === 'ready' && tab.state.data.provider === 'gitlab'
  const copy =
    tab.confirm === 'close'
      ? {
          title: isGitLab
            ? t('pullRequest.prActionsSection.closeMrConfirmTitle', 'Close merge request?')
            : t('pullRequest.prActionsSection.closeConfirmTitle', 'Close pull request?'),
          message: isGitLab
            ? t(
                'pullRequest.prActionsSection.closeMrConfirmMessage',
                '!{{number}} will be closed without merging.',
                { number }
              )
            : t(
                'pullRequest.prActionsSection.closeConfirmMessage',
                '#{{number}} will be closed without merging.',
                { number }
              ),
          confirmLabel: t('common.close', 'Close')
        }
      : tab.confirm === 'unlink'
        ? {
            title: isGitLab
              ? t('pullRequest.tab.unlinkMrConfirmTitle', 'Unlink merge request?')
              : t('pullRequest.tab.unlinkConfirmTitle', 'Unlink pull request?'),
            message: isGitLab
              ? t(
                  'pullRequest.tab.unlinkMrConfirmMessage',
                  '!{{number}} stays open on GitLab; this workspace stops tracking it.',
                  { number }
                )
              : t(
                  'pullRequest.tab.unlinkConfirmMessage',
                  '#{{number}} stays open on GitHub; this workspace stops tracking it.',
                  { number }
                ),
            confirmLabel: t('pullRequest.prActionsSection.unlinkButton', 'Unlink')
          }
        : {
            title: isGitLab
              ? t('pullRequest.prActionsSection.reopenMrConfirmTitle', 'Reopen merge request?')
              : t('pullRequest.prActionsSection.reopenConfirmTitle', 'Reopen pull request?'),
            message: isGitLab
              ? t(
                  'pullRequest.prActionsSection.reopenMrConfirmMessage',
                  '!{{number}} will be reopened.',
                  { number }
                )
              : t(
                  'pullRequest.prActionsSection.reopenConfirmMessage',
                  '#{{number}} will be reopened.',
                  { number }
                ),
            confirmLabel: t('pullRequest.prActionsSection.reopenButton', 'Reopen')
          }
  return (
    <ConfirmModal
      visible={tab.confirm !== null}
      title={copy.title}
      message={copy.message}
      confirmLabel={copy.confirmLabel}
      destructive={tab.confirm === 'close'}
      onConfirm={tab.runConfirm}
      onCancel={() => tab.setConfirm(null)}
    />
  )
}
