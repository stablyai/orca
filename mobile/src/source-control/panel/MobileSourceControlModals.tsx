import { Dialog } from '../../ui/components/Dialog'
import { PickerModal } from '../../components/sheets/PickerModal'
import { openExternalLink as openMobilePrUrl } from '../../platform/external-links/external-link'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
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
    createdPrUrl,
    setCreatedPrUrl,
    createdPrWarning,
    setCreatedPrWarning,
    checkoutBranch,
    runGitAction
  } = state

  return (
    <>
      <Dialog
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
        cancelLabel={t('common.cancel', 'Cancel')}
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
        onClose={() => setDiscardTarget(null)}
      />

      <PickerModal
        visible={showBranchPicker}
        title={t('sourceControl.modals.switchBranchTitle', 'Switch branch')}
        // Real repos list dozens to hundreds of branches; the check marks the current one.
        searchable
        options={(localBranches?.branches ?? []).map((b) => ({ value: b, label: b }))}
        selected={localBranches?.current ?? ''}
        onSelect={(branch) => {
          if (branch !== localBranches?.current) {
            void checkoutBranch(branch)
          } else {
            setShowBranchPicker(false)
          }
        }}
        onClose={() => setShowBranchPicker(false)}
      />

      <Dialog
        visible={createdPrUrl !== null}
        title={t('sourceControl.modals.prCreatedTitle', 'Pull request created')}
        message={
          createdPrWarning
            ? t(
                'sourceControl.modals.openPrWithWarning',
                'Open it in your browser?\n\n{{warning}}',
                {
                  warning: createdPrWarning
                }
              )
            : t('sourceControl.modals.openPrMessage', 'Open it in your browser?')
        }
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={t('common.open', 'Open')}
        onConfirm={() => {
          if (createdPrUrl) {
            openMobilePrUrl(createdPrUrl)
          }
          setCreatedPrUrl(null)
          setCreatedPrWarning(null)
        }}
        onClose={() => {
          setCreatedPrUrl(null)
          setCreatedPrWarning(null)
        }}
      />
    </>
  )
}
