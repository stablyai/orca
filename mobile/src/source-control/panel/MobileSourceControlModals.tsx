import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { PickerModal } from '../../components/sheets/PickerModal'
import { openExternalLink as openMobilePrUrl } from '../../platform/external-links/external-link'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { switchableBranches } from '../branches/switchable-branches'
import { forcePushConfirmCopy } from '../workflows/use-force-push-confirm'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'

type Props = {
  state: MobileSourceControlState
}

export function MobileSourceControlModals({ state }: Props) {
  const t = useMobileTranslation()
  const {
    discardTarget,
    setDiscardTarget,
    showBranchPicker,
    setShowBranchPicker,
    localBranches,
    localBranchesError,
    status,
    loadLocalBranches,
    createdPr,
    setCreatedPr,
    checkoutBranch,
    runGitAction,
    forcePushQuestion,
    answerForcePush
  } = state
  const branchOptions = localBranches
    ? switchableBranches(localBranches, status?.branch).map((b) => ({ value: b, label: b }))
    : []

  return (
    <>
      <ConfirmModal
        visible={discardTarget !== null}
        title={t('sourceControl.modals.discardTitle', 'Discard change')}
        message={
          discardTarget
            ? t(
                'sourceControl.modals.discardConfirmMessage',
                'Discard changes to "{{path}}"? This cannot be undone.',
                { path: discardTarget.path }
              )
            : undefined
        }
        confirmLabel={t('sourceControl.modals.discardButton', 'Discard')}
        destructive
        onConfirm={() => {
          if (discardTarget) {
            void runGitAction(`discard:${discardTarget.path}`, 'git.discard', {
              filePath: discardTarget.path
            })
          }
          setDiscardTarget(null)
        }}
        onCancel={() => setDiscardTarget(null)}
      />

      <ConfirmModal
        visible={forcePushQuestion !== null}
        {...forcePushConfirmCopy(
          forcePushQuestion?.destination ?? '',
          forcePushQuestion?.commitsFirst === true,
          t
        )}
        destructive
        onConfirm={() => answerForcePush(true)}
        onCancel={() => answerForcePush(false)}
      />

      <PickerModal
        visible={showBranchPicker}
        title={t('sourceControl.modals.switchBranchTitle', 'Switch branch')}
        // Real repos list dozens to hundreds of branches; the check marks the current one.
        searchable
        searchPlaceholder={t('pullRequest.createSheet.searchBranches', 'Search branches')}
        // No branch name can hold a space, so typed words stand for the dashed name.
        toSearchQuery={(typed) => typed.trim().replace(/ +/g, '-')}
        options={branchOptions}
        selected={localBranches?.current ?? ''}
        loading={localBranches === null && localBranchesError === null}
        error={localBranchesError}
        onRetry={loadLocalBranches}
        onSelect={(branch) => {
          if (branch !== localBranches?.current) {
            void checkoutBranch(branch)
          } else {
            setShowBranchPicker(false)
          }
        }}
        onClose={() => setShowBranchPicker(false)}
      />

      <ConfirmModal
        visible={createdPr !== null}
        title={
          (createdPr?.existing && createdPr.warning) ||
          t('sourceControl.modals.prCreatedTitle', 'Pull request created')
        }
        message={
          createdPr?.warning && !createdPr.existing
            ? t(
                'sourceControl.modals.openPrWithWarning',
                'Open it in your browser?\n\n{{warning}}',
                {
                  warning: createdPr.warning
                }
              )
            : t('sourceControl.modals.openPrMessage', 'Open it in your browser?')
        }
        confirmLabel={t('common.open', 'Open')}
        onConfirm={() => {
          if (createdPr) {
            openMobilePrUrl(createdPr.url)
          }
          setCreatedPr(null)
        }}
        onCancel={() => setCreatedPr(null)}
      />
    </>
  )
}
