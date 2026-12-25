import React, { useCallback } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isPairedHookTrustPairing } from '@/runtime/repo-hooks/remote-orca-hook-trust'
import type { PersistedTrustedOrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { OrcaHookTrustKind } from '../../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

import {
  getCreatedBranchCopy,
  getAutomationReviewCopy,
  getDeletedArchiveApproveCopy,
  getTitle,
  getDescription,
  getScriptHeading
} from './orca-yaml-trust-copy'
import { appStoreActions } from '@/store/actions'

type ScriptKind = OrcaHookTrustKind

const OrcaYamlTrustDialog = React.memo(function OrcaYamlTrustDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const markOrcaHookScriptConfirmed = appStoreActions.markOrcaHookScriptConfirmed
  const markOrcaHookRepoAlwaysTrusted = appStoreActions.markOrcaHookRepoAlwaysTrusted

  const isOpen = activeModal === 'confirm-orca-yaml-hooks'
  const repoId = typeof modalData.repoId === 'string' ? modalData.repoId : ''
  const repoName =
    typeof modalData.repoName === 'string'
      ? modalData.repoName
      : t('auto.components.sidebar.OrcaYamlTrustDialog.thisRepository', 'this repository')
  const scriptKind: ScriptKind =
    modalData.scriptKind === 'archive'
      ? 'archive'
      : modalData.scriptKind === 'issueCommand'
        ? 'issueCommand'
        : modalData.scriptKind === 'vmRecipe'
          ? 'vmRecipe'
          : 'setup'
  const scriptContent = typeof modalData.scriptContent === 'string' ? modalData.scriptContent : ''
  const isVmRecipe = scriptKind === 'vmRecipe'
  const contentHash = typeof modalData.contentHash === 'string' ? modalData.contentHash : ''
  const versionOnly = modalData.versionOnly === true
  const repoWideTrust = modalData.repoWideTrust === true
  const automation = modalData.automation === true
  const sharedFolder = typeof modalData.sharedFolder === 'string' ? modalData.sharedFolder : ''
  const executionHostName =
    typeof modalData.executionHostName === 'string' ? modalData.executionHostName : ''
  const hostId = parseExecutionHostId(
    typeof modalData.hostId === 'string' ? modalData.hostId : undefined
  )?.id
  const pairedTrustPairing = isPairedHookTrustPairing(modalData.pairedTrustPairing)
    ? modalData.pairedTrustPairing
    : undefined
  const previouslyApproved = versionOnly && modalData.previouslyApproved === true
  const reviewCopy =
    modalData.skippedSetupReview === 'created-branch'
      ? getCreatedBranchCopy(t)
      : modalData.skippedSetupReview === 'automation'
        ? getAutomationReviewCopy(t)
        : modalData.skippedSetupReview === 'deleted-archive'
          ? getDeletedArchiveApproveCopy(repoName, t)
          : null
  const hideRunOnce =
    automation ||
    modalData.skippedSetupReview === 'deleted-archive' ||
    modalData.skippedSetupReview === 'settings'
  const onResolve = typeof modalData.onResolve === 'function' ? modalData.onResolve : null

  const resolveAndClose = useCallback(
    (decision: 'run' | 'trust' | 'skip') => {
      let persistence: Promise<PersistedTrustedOrcaHooks | null> | undefined
      if (decision !== 'skip' && repoId) {
        const pairingOption = pairedTrustPairing ? { pairing: pairedTrustPairing } : undefined
        if (decision === 'trust') {
          persistence = markOrcaHookRepoAlwaysTrusted(repoId, hostId, pairingOption)
        } else if (versionOnly && contentHash) {
          persistence = markOrcaHookScriptConfirmed(
            repoId,
            scriptKind,
            contentHash,
            hostId,
            pairingOption
          )
        }
      }
      onResolve?.(decision, persistence)
      closeModal()
    },
    [
      versionOnly,
      closeModal,
      contentHash,
      hostId,
      markOrcaHookRepoAlwaysTrusted,
      markOrcaHookScriptConfirmed,
      onResolve,
      pairedTrustPairing,
      repoId,
      scriptKind
    ]
  )

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        resolveAndClose('skip')
      }
    },
    [resolveAndClose]
  )

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent surface="security" className="max-w-md sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {reviewCopy?.title ?? getTitle(scriptKind, repoName, previouslyApproved, t)}
          </DialogTitle>
          <DialogDescription className="text-xs">
            <Trans
              i18n={i18n}
              defaults={
                reviewCopy?.description ??
                getDescription(
                  scriptKind,
                  previouslyApproved,
                  t,
                  Boolean(sharedFolder),
                  Boolean(executionHostName)
                )
              }
              components={{
                code: <code />,
                repo: <>{repoName}</>,
                host: <bdi className="wrap-anywhere">{executionHostName}</bdi>,
                folder: <code className="wrap-anywhere">{sharedFolder}</code>
              }}
            />
          </DialogDescription>
        </DialogHeader>

        {scriptContent && (
          <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2">
            <div className="mb-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
              {reviewCopy?.heading ?? getScriptHeading(scriptKind, previouslyApproved, t)}
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground scrollbar-sleek">
              {scriptContent}
            </pre>
          </div>
        )}

        {isVmRecipe && (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.sidebar.OrcaYamlTrustDialog.vmRecipeApprovalScope',
              'This approves the VM recipes shown for this repository on this computer. The CLI can use approved versions without asking, including in scripts. To revoke approval for new VMs, choose {{revoke}} under {{scripts}} in the repository settings. Existing VMs keep their saved lifecycle commands.',
              {
                revoke: t(
                  'components.settings.RepositoryHooksSection.revokeOrcaYamlApproval',
                  'Revoke'
                ),
                scripts: t(
                  'components.settings.RepositoryHooksSection.orcaYamlApprovalTitle',
                  'orca.yaml scripts'
                )
              }
            )}
          </p>
        )}

        {repoWideTrust && (
          <p className="text-xs text-muted-foreground">
            <Trans
              i18n={i18n}
              defaults={t(
                'worktree.setupTrust.alwaysTrustScope',
                'Always trust runs future <code>orca.yaml</code> changes in <repo/> without asking.'
              )}
              components={{ code: <code />, repo: <>{repoName}</> }}
            />
          </p>
        )}

        <DialogFooter className="min-w-0 sm:flex-wrap">
          <Button variant="ghost" onClick={() => resolveAndClose('skip')}>
            {t('auto.components.sidebar.OrcaYamlTrustDialog.43b7bec4cd', "Don't run")}
          </Button>
          {(!hideRunOnce || versionOnly) && (
            <Button
              variant={repoWideTrust ? 'secondary' : 'default'}
              autoFocus={!repoWideTrust}
              onClick={() => resolveAndClose('run')}
            >
              {isVmRecipe
                ? t(
                    'auto.components.sidebar.OrcaYamlTrustDialog.vmRecipeApprove',
                    'Approve and run'
                  )
                : versionOnly
                  ? t('auto.components.sidebar.OrcaYamlTrustDialog.f3e2b868fb', 'Run hooks')
                  : t('worktree.setupTrust.runOnce', 'Run once')}
            </Button>
          )}
          {/* Why: repo-wide trust is ignored for a repo id on several hosts. */}
          {repoWideTrust && (
            <Button autoFocus onClick={() => resolveAndClose('trust')}>
              {t('worktree.setupTrust.alwaysTrust', 'Always trust')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default OrcaYamlTrustDialog
