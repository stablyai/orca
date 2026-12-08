import { useState } from 'react'
import { GitMerge } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { GitHubPRMergeMethod } from '../../../../../src/shared/github/pull-requests/pull-request-types'
import { resolveGitHubPRMergeMethods } from '../../../../../src/shared/github/pull-requests/merge/pull-request-merge-methods'
import { KeyedBottomDrawer } from '../../../components/bottom-drawer/keyed-bottom-drawer'
import { View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { Button } from '../../../ui/components/Button'
import { Dialog } from '../../../ui/components/Dialog'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { TextArea, TextField } from '../../../ui/components/TextField'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { SheetForm } from '../../../ui/components/sheet-form'
import { presentPrMerge } from './actions/pr-actions-state'
import { PrCreateSheet } from './sheets/PrCreateSheet'
import { PrReviewersSheet } from './sheets/PrReviewersSheet'
import { MobileLinkPrForm } from './sheets/MobileLinkPrForm'
import { livePrDetails, readyPrData, type MobilePrTab } from './use-mobile-pr-tab'
import type { PrTabSheetRequest } from './pr-tab-requests'
import { draftTextHash, workspaceDraftRowKey } from '../../../drafts/durable-draft-rows'
import { useDurableDraftField } from '../../../drafts/durable-draft-fields'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'

// Sheets for the PR tab's decisions; one Modal swaps between them so iOS never stacks presentations.
export function MobilePrTabSheets({ tab }: { tab: MobilePrTab }) {
  const t = useMobileTranslation()
  const [linkingRequestId, setLinkingRequestId] = useState<number | null>(null)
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
        dismissible={!tab.creatingPr && !linkingPr}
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
                  onCancel={tab.closeSheet}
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
  base: string,
  t: Translate
): { title: string; subtitle: string } {
  switch (method) {
    case 'squash':
      return {
        title: t('pullRequest.prActionsState.methodSquash', 'Squash and merge'),
        subtitle: t('pullRequest.mergeSheet.squashDetail', 'One commit on {{base}}', { base })
      }
    case 'merge':
      return {
        title: t('pullRequest.prActionsState.methodMerge', 'Create merge commit'),
        subtitle: t('pullRequest.mergeSheet.mergeDetail', 'Keeps every commit')
      }
    case 'rebase':
      return {
        title: t('pullRequest.prActionsState.methodRebase', 'Rebase and merge'),
        subtitle: t('pullRequest.mergeSheet.rebaseDetail', 'Replays each commit onto {{base}}', {
          base
        })
      }
  }
}

// Lists only the methods the repo allows, starting on its default; mobile used to merge with the default only.
function PrMergeSheet({ tab, request }: { tab: MobilePrTab; request: PrTabSheetRequest }) {
  const t = useMobileTranslation()
  const data = readyPrData(tab)
  const settings = data?.pr.mergeMethodSettings ?? null
  const { defaultMethod, methods } = resolveGitHubPRMergeMethods(settings)
  const [method, setMethod] = useState<GitHubPRMergeMethod>(defaultMethod)
  // Merge the head the sheet opened on; a push read while it is up must not be merged unseen.
  const [reviewedHeadSha] = useState(data?.pr.headSha ?? null)
  const [submitted, setSubmitted] = useState(false)
  if (!data) {
    return null
  }
  const pr = data.pr
  const base = pr.baseRefName ?? 'main'
  const merge = presentPrMerge({ ...pr, state: tab.actions.resolveState(pr.state) }, method, t)
  const busy = tab.actions.isBusy({ kind: 'merge' })
  const run = async () => {
    // A click from an outgoing presentation sends nothing.
    if (!tab.ownsSheet(request)) {
      return
    }
    setSubmitted(true)
    if (await tab.actions.merge(method, reviewedHeadSha)) {
      tab.closeSheetIf(request)
    }
  }
  return (
    <View className="pb-4">
      <SheetHeader
        kind="form"
        title={t('pullRequest.mergeSheet.title', 'Merge #{{number}}', { number: pr.number })}
        cancel={{ label: t('common.cancel', 'Cancel'), onPress: tab.closeSheet }}
      />
      {/* The method rows pick, so "Into main" heads them; the verb is the one primary below. */}
      <ListSection
        variant="plain"
        first
        header={t('pullRequest.mergeSheet.subtitle', 'Into {{base}}', { base })}
      >
        {methods.map((value) => {
          const copy = mergeMethodCopy(value, base, t)
          return (
            <ListRow
              key={value}
              title={copy.title}
              subtitle={copy.subtitle}
              selected={value === method}
              role="radio"
              onPress={() => setMethod(value)}
              disabled={busy}
            />
          )
        })}
      </ListSection>
      {pr.stack ? (
        <Text variant="footnote" tone="muted" className="px-4 pt-2">
          {merge.confirmMessage}
        </Text>
      ) : null}
      {submitted && tab.actions.error ? (
        <Text variant="footnote" tone="danger" className="px-4 pt-2">
          {tab.actions.error}
        </Text>
      ) : !merge.enabled && merge.hint ? (
        <Text variant="footnote" tone="muted" className="px-4 pt-2">
          {merge.hint}
        </Text>
      ) : null}
      <View className="px-4 pt-6">
        <Button
          icon={GitMerge}
          label={merge.label}
          size="lg"
          loading={busy}
          disabled={!merge.enabled}
          onPress={() => void run()}
        />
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
    if (await textAction.save(field, sent, current)) {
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
  const label =
    field === 'title'
      ? t('pullRequest.createSheet.titleLabel', 'Title')
      : t('pullRequest.createSheet.descriptionLabel', 'Description')
  const onChangeText = (value: string) => {
    textAction.touch()
    setDraft(value)
  }
  const error = textAction.error ?? undefined
  return (
    <View className="pb-4">
      <SheetHeader
        kind="form"
        title={
          field === 'title'
            ? t('pullRequest.editSheet.title', 'Edit title')
            : t('pullRequest.editSheet.description', 'Edit description')
        }
        cancel={{ label: t('common.cancel', 'Cancel'), onPress: cancel }}
        confirm={{
          label: t('common.save', 'Save'),
          onPress: () => void save(),
          // Dimmed while it saves, and for an empty title.
          disabled: textAction.saving || (field === 'title' && draft.trim().length === 0)
        }}
      />
      <SheetForm>
        {field === 'body' ? (
          <TextArea
            label={label}
            value={draft}
            onChangeText={onChangeText}
            disabled={textAction.saving}
            error={error}
            autoFocus
          />
        ) : (
          <TextField
            label={label}
            value={draft}
            onChangeText={onChangeText}
            disabled={textAction.saving}
            error={error}
            autoFocus
          />
        )}
      </SheetForm>
    </View>
  )
}

function PrTabConfirm({ tab, t }: { tab: MobilePrTab; t: Translate }) {
  const number = tab.state.kind === 'ready' ? tab.state.data.pr.number : 0
  const copy =
    tab.confirm === 'close'
      ? {
          title: t('pullRequest.prActionsSection.closeConfirmTitle', 'Close pull request?'),
          message: t(
            'pullRequest.prActionsSection.closeConfirmMessage',
            '#{{number}} will be closed without merging.',
            { number }
          ),
          confirmLabel: t('common.close', 'Close')
        }
      : tab.confirm === 'unlink'
        ? {
            title: t('pullRequest.tab.unlinkConfirmTitle', 'Unlink pull request?'),
            message: t(
              'pullRequest.tab.unlinkConfirmMessage',
              '#{{number}} stays open on GitHub; this workspace stops tracking it.',
              { number }
            ),
            confirmLabel: t('pullRequest.prActionsSection.unlinkButton', 'Unlink')
          }
        : {
            title: t('pullRequest.prActionsSection.reopenConfirmTitle', 'Reopen pull request?'),
            message: t(
              'pullRequest.prActionsSection.reopenConfirmMessage',
              '#{{number}} will be reopened.',
              { number }
            ),
            confirmLabel: t('pullRequest.prActionsSection.reopenButton', 'Reopen')
          }
  return (
    <Dialog
      visible={tab.confirm !== null}
      title={copy.title}
      message={copy.message}
      cancelLabel={t('common.cancel', 'Cancel')}
      confirmLabel={copy.confirmLabel}
      destructive={tab.confirm === 'close'}
      onConfirm={tab.runConfirm}
      onClose={() => tab.setConfirm(null)}
    />
  )
}
