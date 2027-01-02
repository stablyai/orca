import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  SkillInstallDestination,
  SkillInstallPreview,
  SkillInstallResult
} from '#shared/skills/installation/skill-install-contract'
import { parseSkillShareId } from '#shared/skills/sharing/skill-share-link'
import { skillInstallWorkspaceChoices } from './skill-install-workspace-choices'
import {
  isSkillBundleVersion,
  type ResolvedSkillShare
} from '../sharing/skill-share-version-summary'
import { SkillBundleInstallFlow } from './SkillBundleInstallFlow'
import { useSkillInstallHostBlock } from './use-skill-install-host-block'
import { SkillInstallHostBlockNotice } from './SkillInstallHostBlockNotice'
import { SkillInstallTargetFields } from './SkillInstallTargetFields'
import { defaultSelectedSkillProviders } from './skill-install-provider-groups'
import { useSkillInstallDetectedAgents } from './use-skill-install-detected-agents'
import type { SkillInstallProviderId } from '#shared/skills/installation/skill-install-providers'
import {
  SkillInstallOutcome,
  SkillInstallReview,
  SkillShareLinkInputForm
} from './SkillInstallReviewContent'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import { useSkillInstallProgress } from './skill-install-progress-state'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { resolveSkillShareForInstall } from './preview/skill-warning-preview-gate'
import { useSkillInstallRisk } from './use-skill-install-risk'
import { SkillInstallDialogFooter } from './SkillInstallDialogFooter'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useFoldersOnOffer } from '@/store/workspaces/catalog/folders-on-offer'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

export function SkillInstallDialog({
  open,
  onOpenChange,
  initialLink = ''
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialLink?: string
}): React.JSX.Element {
  const t = useTranslate()
  const pendingSkillShareId = useAppStoreKey('pendingSkillShareId')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatus = useRuntimeStatusByEnvironmentId()
  const worktreesByRepo = useAppStore((state) => selectWorktreesByRepo(state))
  const repos = useAppStoreKey('repos')
  const folderWorkspaces = useFoldersOnOffer()
  const [link, setLink] = useState(initialLink)
  const [preview, setPreview] = useState<ResolvedSkillShare | null>(null)
  const [environmentId, setEnvironmentId] = useState<string>('local')
  const [scope, setScope] = useState<'global' | 'workspace'>('global')
  // Null follows detection across target changes instead of freezing the first machine’s default.
  const [providerChoice, setProviderChoice] = useState<Set<SkillInstallProviderId> | null>(null)
  const [workspace, setWorkspace] = useState<string>('')
  const [executionTarget, setExecutionTarget] = useState<{ kind: 'wsl'; distro: string } | null>(
    null
  )
  const [busy, setBusy] = useState(false)
  const [bundleBusy, setBundleBusy] = useState(false)
  const [bundleDirty, setBundleDirty] = useState(false)
  const autoResolved = useRef(false)
  const [initialLinkPending, setInitialLinkPending] = useState(Boolean(initialLink))
  const resolveGeneration = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SkillInstallResult | null>(null)
  const [destinationPreview, setDestinationPreview] = useState<SkillInstallPreview | null>(null)
  const installProgress = useSkillInstallProgress(open)
  const hostBlock = useSkillInstallHostBlock(environmentId)
  const detectedAgents = useSkillInstallDetectedAgents({
    environmentId,
    wslDistro: executionTarget?.distro ?? null
  })
  const defaultProviders = defaultSelectedSkillProviders(detectedAgents)
  const providers = providerChoice ?? defaultProviders
  const installRisk = useSkillInstallRisk(preview?.version ?? null)

  const workspaceChoices = useMemo(
    () => skillInstallWorkspaceChoices({ environmentId, folderWorkspaces, repos, worktreesByRepo }),
    [environmentId, folderWorkspaces, repos, worktreesByRepo]
  )

  const resolveLink = useCallback(async (value: string): Promise<void> => {
    const generation = ++resolveGeneration.current
    const shareId = parseSkillShareId(value)
    if (!shareId) {
      setBusy(false)
      setError(
        translate(
          'auto.components.skills.install.enterShareLink',
          'Enter an Orca skill share link.'
        )
      )
      return
    }
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const operation = await resolveSkillShareForInstall(shareId)
      if (generation !== resolveGeneration.current) {
        return
      }
      if (operation.status !== 'ok') {
        setError(
          operation.status === 'unconfigured'
            ? operation.message
            : translate(
                'auto.components.skills.install.shareUnavailable',
                'This share is unavailable. The link may be invalid, expired, or revoked.'
              )
        )
        return
      }
      setPreview({ shareId, version: operation.value.version })
    } catch (cause) {
      if (generation !== resolveGeneration.current) {
        return
      }
      console.warn('[skills] share resolution failed:', cause)
      setError(
        translate(
          'auto.components.skills.install.shareUnavailable',
          'This share is unavailable. The link may be invalid, expired, or revoked.'
        )
      )
    } finally {
      if (generation === resolveGeneration.current) {
        setBusy(false)
      }
    }
  }, [])

  const inspect = (): Promise<void> => resolveLink(link)

  /** Skip the paste step while a caller-supplied link resolves, until preview or error arrives. */
  const resolvingInitialLink = initialLinkPending && !preview && !error
  const activeShareId = preview?.shareId ?? parseSkillShareId(link)

  useEffect(() => {
    if (!open || !pendingSkillShareId) {
      return
    }
    if (pendingSkillShareId === activeShareId) {
      appStoreActions.clearPendingSkillShare()
    }
  }, [activeShareId, open, pendingSkillShareId])

  // A supplied link opens directly on review rather than asking the user to paste it again.
  useEffect(() => {
    if (!open || !initialLink || autoResolved.current) {
      return
    }
    autoResolved.current = true
    void resolveLink(initialLink).finally(() => setInitialLinkPending(false))
  }, [initialLink, open, resolveLink])

  const install = async (discardLocal = false): Promise<void> => {
    if (!preview) {
      return
    }
    const choice = workspaceChoices.find((candidate) => candidate.id === workspace)
    if (scope === 'workspace' && !choice) {
      setError(t('auto.components.skills.install.chooseWorkspace', 'Choose a workspace.'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const destination: SkillInstallDestination =
        scope === 'global'
          ? { scope: 'global', ...(executionTarget ? { executionTarget } : {}) }
          : choice?.kind === 'worktree'
            ? { scope: 'workspace', worktreeId: choice.id }
            : { scope: 'workspace', folderWorkspaceId: choice!.id }
      if (!discardLocal) {
        const checked = await window.api.skills.previewInstall({
          ...(environmentId === 'local' ? {} : { environmentId }),
          name: preview.version.name,
          package: {
            packageId: preview.version.packageId,
            versionId: preview.version.versionId,
            packageDigest: preview.version.packageDigest,
            archiveSha256: preview.version.archiveSha256,
            compressedBytes: preview.version.compressedBytes
          },
          destination
        })
        if (checked.status === 'unsupported') {
          setError(checked.message)
          return
        }
        setDestinationPreview(checked.value)
        if (
          ['modified', 'unowned', 'external-link', 'name-collision'].includes(
            checked.value.currentState
          )
        ) {
          setResult(null)
          return
        }
      }
      const operationId = createBrowserUuid()
      installProgress.begin(operationId)
      const operation = await window.api.skills.installShare({
        shareId: preview.shareId,
        versionId: preview.version.versionId,
        operationId,
        ...(environmentId === 'local' ? {} : { environmentId }),
        destination,
        providers: [...providers],
        ...(discardLocal ? { conflictResolution: 'replace-and-discard-local' } : {})
      })
      if (operation.status === 'cancelled') {
        const { name, packageDigest } = preview.version
        setResult({ operationId, name, packageDigest, status: 'cancelled', placements: [] })
        return
      }
      if (operation.status === 'unsupported') {
        setError(operation.message)
        return
      }
      if (operation.status !== 'ok') {
        setError(
          operation.status === 'reconnect-required'
            ? t(
                'auto.components.skills.install.reconnectBeforeInstalling',
                'Reconnect your Orca account before installing.'
              )
            : operation.message
        )
        return
      }
      setResult(operation.value)
      if (!['conflict', 'failed', 'cancelled'].includes(operation.value.status)) {
        notifyInstalledAgentSkillsChanged()
      }
    } catch (cause) {
      console.warn('[skills] install failed:', cause)
      setError(
        t(
          'auto.components.skills.install.requestedVersionVerificationFailed',
          'Installation failed before Orca could verify the requested version.'
        )
      )
    } finally {
      installProgress.finish()
      setBusy(false)
    }
  }

  const cancelInstall = async (): Promise<void> => {
    if (!installProgress.activeOperationId) {
      return
    }
    const cancelled = await window.api.skills.cancelInstall({
      operationId: installProgress.activeOperationId,
      ...(environmentId === 'local' ? {} : { environmentId })
    })
    if (!cancelled.cancelled) {
      setError(
        t(
          'auto.components.skills.install.destinationAlreadyFinished',
          'The destination had already finished this installation.'
        )
      )
    }
  }

  const resetDestinationReview = (): void => {
    setDestinationPreview(null)
    setResult(null)
  }

  const close = (): void => {
    setPreview(null)
    setDestinationPreview(null)
    setError(null)
    setLink('')
    setEnvironmentId('local')
    setScope('global')
    setProviderChoice(null)
    setWorkspace('')
    setExecutionTarget(null)
    setBundleBusy(false)
    setBundleDirty(false)
    onOpenChange(false)
  }

  const bundleVersion = preview && isSkillBundleVersion(preview.version) ? preview.version : null
  const hasManualLink = link.trim() !== '' && link.trim() !== initialLink.trim()
  const hasUnsavedDraft = !preview
    ? link.trim() !== initialLink.trim()
    : bundleVersion
      ? bundleDirty
      : (!result || result.status === 'conflict') &&
        (hasManualLink ||
          environmentId !== 'local' ||
          scope !== 'global' ||
          executionTarget !== null ||
          (providerChoice !== null &&
            (providerChoice.size !== defaultProviders.size ||
              [...providerChoice].some((id) => !defaultProviders.has(id)))))
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => hasUnsavedDraft)

  const yieldToPendingShare = useEffectEvent((): void => {
    const installing = bundleBusy || (busy && preview !== null)
    if (pendingSkillShareId !== activeShareId && !installing && !hasUnsavedDraft) {
      close()
    }
  })
  // Checked only when a link arrives, so an install that finishes later keeps its result on screen.
  useEffect(() => {
    if (open && pendingSkillShareId) {
      yieldToPendingShare()
    }
  }, [open, pendingSkillShareId])

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && !bundleBusy && close()}>
      {/* Grid children need min-w-0 to wrap long paths/names; clip residual horizontal overflow. */}
      <DialogContent
        className="max-h-[calc(100vh-3rem)] overflow-x-hidden overflow-y-auto scrollbar-sleek sm:max-w-xl [&>*]:min-w-0"
        aria-describedby={undefined}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle>
            {bundleVersion
              ? t('auto.components.skills.SkillInstallDialog.01c5a14e01', 'Install shared skills')
              : t('auto.components.skills.SkillInstallDialog.fcbec627cc', 'Install shared skill')}
          </DialogTitle>
        </DialogHeader>

        {resolvingInitialLink ? (
          // Avoid flashing the paste form while the supplied link’s review loads.
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('auto.components.skills.SkillInstallDialog.opening', 'Opening this link…')}
          </p>
        ) : !preview ? (
          <SkillShareLinkInputForm
            link={link}
            error={error}
            onLinkChange={(next) => {
              // Why: a lookup still running is for the old link, so its answer must not land.
              resolveGeneration.current += 1
              setBusy(false)
              setLink(next)
              setError(null)
            }}
            onSubmit={() => void inspect()}
          />
        ) : bundleVersion ? (
          <SkillBundleInstallFlow
            shareId={preview.shareId}
            version={bundleVersion}
            hasManualLink={hasManualLink}
            onClose={close}
            onBusyChange={setBundleBusy}
            onDirtyChange={setBundleDirty}
          />
        ) : result && result.status !== 'conflict' ? (
          <>
            <SkillInstallOutcome result={result} />
            {hostBlock && ['partial', 'failed', 'cancelled'].includes(result.status) ? (
              <SkillInstallHostBlockNotice block={hostBlock} busy={busy} onLeave={close} />
            ) : null}
          </>
        ) : (
          <SkillInstallReview
            preview={preview}
            destinationPreview={destinationPreview}
            result={result}
            busy={busy}
            hostBlocked={hostBlock !== null}
            riskSummary={installRisk!}
            onDiscard={() => void install(true)}
          >
            <SkillInstallTargetFields
              environmentId={environmentId}
              onEnvironmentChange={(value) => {
                setEnvironmentId(value)
                resetDestinationReview()
              }}
              scope={scope}
              onScopeChange={(value) => {
                setScope(value)
                resetDestinationReview()
              }}
              workspace={workspace}
              onWorkspaceChange={(value) => {
                setWorkspace(value)
                resetDestinationReview()
              }}
              executionTarget={executionTarget}
              onExecutionTargetChange={(value) => {
                setExecutionTarget(value)
                resetDestinationReview()
              }}
              providers={providers}
              detectedAgents={detectedAgents}
              onProvidersChange={setProviderChoice}
              busy={busy}
              runtimeEnvironments={runtimeEnvironments}
              runtimeStatus={runtimeStatus}
              hostBlock={hostBlock}
              onLeave={close}
              workspaceChoices={workspaceChoices}
            />
          </SkillInstallReview>
        )}

        {!bundleVersion && preview && error ? (
          <p className="text-xs text-destructive wrap-anywhere" role="alert">
            {error}
          </p>
        ) : null}
        {!bundleVersion && installProgress.phaseLabel ? (
          <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
            {installProgress.phaseLabel}
          </p>
        ) : null}
        <SkillInstallDialogFooter
          activeOperationId={installProgress.activeOperationId}
          busy={busy}
          hasBundleVersion={Boolean(bundleVersion)}
          hasPreview={Boolean(preview)}
          resolvingInitialLink={resolvingInitialLink}
          result={result}
          scope={scope}
          workspace={workspace}
          hostBlocked={hostBlock !== null}
          onCancelInstall={() => void cancelInstall()}
          onClose={close}
          onInspect={() => void inspect()}
          onInstall={(discardLocal) => void install(discardLocal)}
        />
      </DialogContent>
    </Dialog>
  )
}
