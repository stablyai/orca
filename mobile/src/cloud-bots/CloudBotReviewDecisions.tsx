import { useRef, useState } from 'react'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import type { NeedsYouItem } from '../../../src/shared/cloud-bots/cloud-bots-conversation-wire'
import { CloudBotComposer } from './CloudBotComposer'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import { failureMessage, failureState } from './cloud-bots-display'
import { retryableRequestIds } from './cloud-bots-request-id'
import { diffMatchesApproval, type ReviewDiff } from './cloud-bots-review'
import { useCloudBotsRequest } from './use-cloud-bots'

/**
 * A publish approval's decisions on the phone: Approve (confirmed) and Request changes with a note,
 * both bound to the head and diff on screen. When the diff no longer matches what the approval asks
 * about, or the server answers `approval_stale`, only "Load new changes" is offered.
 */
export function CloudBotReviewDecisions({
  item,
  diff,
  onReload,
  onDecided
}: {
  item: NeedsYouItem
  diff: ReviewDiff
  onReload: () => void
  onDecided: () => void
}) {
  const t = useMobileTranslation()
  const request = useCloudBotsRequest()
  const approveIds = useRef(retryableRequestIds())
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [staleAnswer, setStaleAnswer] = useState(false)
  const approvalId = item.approval!.approvalId
  const stale = staleAnswer || !diffMatchesApproval(item, diff)
  const decide = async (
    decision: 'approve' | 'request_changes',
    requestId: string,
    note?: string
  ) => {
    await request((call) =>
      call(
        'decideApproval',
        {
          approvalId,
          decision,
          expectedHeadSha: diff.headSha,
          expectedDiffSha256: diff.diffSha256,
          ...(note ? { note } : {})
        },
        { requestId }
      )
    )
    onDecided()
  }
  const isStale = (failure: unknown) => cloudBotsFailureOf(failure)?.code === 'approval_stale'
  if (stale) {
    return (
      <>
        <SettingsNote alert>
          {t(
            'cloudBots.review.stale',
            'The changes moved since this was asked. Load the new changes before deciding.'
          )}
        </SettingsNote>
        <ListRow
          title={t('cloudBots.review.reload', 'Load new changes')}
          accessibilityRole="button"
          accent
          onPress={() => {
            setStaleAnswer(false)
            onReload()
          }}
        />
      </>
    )
  }
  return (
    <>
      <ConfirmModal
        visible={confirm}
        title={t('cloudBots.review.approveTitle', 'Approve and open the PR?')}
        message={t(
          'cloudBots.review.approveMessage',
          'The bot opens its pull request with exactly these changes.'
        )}
        confirmLabel={t('cloudBots.review.approve', 'Approve')}
        onConfirm={() => {
          setConfirm(false)
          setBusy(true)
          setError(null)
          decide('approve', approveIds.current.idFor(diff.diffSha256))
            .then(() => approveIds.current.settled())
            .catch((failure: unknown) =>
              isStale(failure)
                ? setStaleAnswer(true)
                : setError(failureMessage(failureState(cloudBotsFailureOf(failure)), t))
            )
            .finally(() => setBusy(false))
        }}
        onCancel={() => setConfirm(false)}
      />
      <ListRow
        title={t('cloudBots.review.approveRow', 'Approve and open PR')}
        accessibilityRole="button"
        strong
        busy={busy}
        onPress={() => setConfirm(true)}
        testID="cloud-bot-approve"
      />
      <CloudBotComposer
        testID="cloud-bot-request-changes"
        placeholder={t('cloudBots.review.changesPlaceholder', 'What should change?')}
        sendLabel={t('cloudBots.review.requestChanges', 'Request changes')}
        onSend={async (note, requestId) => {
          try {
            await decide('request_changes', requestId, note)
          } catch (failure) {
            if (isStale(failure)) {
              setStaleAnswer(true)
              return
            }
            throw failure
          }
        }}
      />
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
    </>
  )
}
