import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  SkillInstallDestination,
  SkillInstallPreview,
  SkillInstallResult
} from '../../../../../shared/skills/installation/skill-install-contract'
import { parseSkillShareId } from '../../../../../shared/skills/sharing/skill-share-link'
import { skillInstallWorkspaceChoices } from './skill-install-workspace-choices'
import {
  isSkillBundleVersion,
  type ResolvedSkillShare
} from '../sharing/skill-share-version-summary'
import { SkillBundleInstallFlow } from './SkillBundleInstallFlow'
import { SkillInstallTargetFields } from './SkillInstallTargetFields'
import { defaultSelectedSkillProviders } from './skill-install-provider-groups'
import { useSkillInstallDetectedAgents } from './use-skill-install-detected-agents'
import type { SkillInstallProviderId } from '../../../../../shared/skills/installation/skill-install-providers'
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
import { useMountedRef } from '@/hooks/useMountedRef'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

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
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatus = useRuntimeStatusByEnvironmentId()
  const worktreesByRepo = useAppStore((state) => selectWorktreesByRepo(state))
  const repos = useAppStoreKey('repos')
  const folderWorkspaces = useAppStore((state) => selectFolderWorkspaces(state))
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
  const autoResolved = useRef(false)
  const resolveGenerationRef = useRef(0)
  const mountedRef = useMountedRef()
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SkillInstallResult | null>(null)
  const [destinationPreview, setDestinationPreview] = useState<SkillInstallPreview | null>(null)
  const installProgress = useSkillInstallProgress(open)
  const detectedAgents = useSkillInstallDetectedAgents({
    environmentId,
    wslDistro: executionTarget?.distro ?? null
  })
  const providers = providerChoice ?? defaultSelectedSkillProviders(detectedAgents)
  const installRisk = useSkillInstallRisk(preview?.version ?? null)

  const workspaceChoices = useMemo(
    () => skillInstallWorkspaceChoices({ environmentId, folderWorkspaces, repos, worktreesByRepo }),
    [environmentId, folderWorkspaces, repos, worktreesByRepo]
  )

  const resolveLink = useCallback(
    async (value: string): Promise<void> => {
      const generation = ++resolveGenerationRef.current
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
        if (!mountedRef.current || resolveGenerationRef.current !== generation) {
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
        if (!mountedRef.current || resolveGenerationRef.current !== generation) {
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
        if (mountedRef.current && resolveGenerationRef.current === generation) {
          setBusy(false)
        }
      }
    },
    [mountedRef]
  )

  const inspect = (): Promise<void> => resolveLink(link)

  /** Skip the paste step while a caller-supplied link resolves, until preview or error arrives. */
  const resolvingInitialLink = Boolean(initialLink) && !preview && !error

  // A supplied link opens directly on review rather than asking the user to paste it again.
  useEffect(() => {
    if (!open || !initialLink || autoResolved.current) {
      return
    }
    autoResolved.current = true
    void resolveLink(initialLink)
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
    try {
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
    } catch (cause) {
      console.warn('[skills] cancel install failed:', cause)
      setError(
        readIpcErrorDetail(cause) ??
          t(
            'auto.components.skills.install.cancelFailed',
            'Could not cancel the installation. It may still finish.'
          )
      )
    }
  }

  const resetDialogState = useCallback((): void => {
    resolveGenerationRef.current += 1
    autoResolved.current = false
    setPreview(null)
    setDestinationPreview(null)
    setResult(null)
    setError(null)
    setLink('')
    setEnvironmentId('local')
    setScope('global')
    setProviderChoice(null)
    setWorkspace('')
    setExecutionTarget(null)
    setBusy(false)
    setBundleBusy(false)
  }, [])

  useEffect(() => {
    if (!open) {
      resolveGenerationRef.current += 1
      autoResolved.current = false
    }
  }, [open])

  const close = (): void => {
    resetDialogState()
    onOpenChange(false)
  }

  const bundleVersion = preview && isSkillBundleVersion(preview.version) ? preview.version : null

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && !bundleBusy && close()}>
      {/* Grid children need min-w-0 to wrap long paths/names; clip residual horizontal overflow. */}
      <DialogContent
        className="max-h-[calc(100vh-3rem)] overflow-x-hidden overflow-y-auto scrollbar-sleek sm:max-w-xl [&>*]:min-w-0"
        aria-describedby={undefined}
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
              setLink(next)
              setError(null)
            }}
            onSubmit={() => void inspect()}
          />
        ) : bundleVersion ? (
          <SkillBundleInstallFlow
            shareId={preview.shareId}
            version={bundleVersion}
            onClose={close}
            onBusyChange={setBundleBusy}
          />
        ) : result && result.status !== 'conflict' ? (
          <SkillInstallOutcome result={result} />
        ) : (
          <SkillInstallReview
            preview={preview}
            destinationPreview={destinationPreview}
            result={result}
            busy={busy}
            riskSummary={installRisk!}
            onDiscard={() => void install(true)}
          >
            <SkillInstallTargetFields
              environmentId={environmentId}
              onEnvironmentChange={(value) => {
                setEnvironmentId(value)
                setDestinationPreview(null)
              }}
              scope={scope}
              onScopeChange={(value) => {
                setScope(value)
                setDestinationPreview(null)
              }}
              workspace={workspace}
              onWorkspaceChange={(value) => {
                setWorkspace(value)
                setDestinationPreview(null)
              }}
              executionTarget={executionTarget}
              onExecutionTargetChange={(value) => {
                setExecutionTarget(value)
                setDestinationPreview(null)
              }}
              providers={providers}
              detectedAgents={detectedAgents}
              onProvidersChange={setProviderChoice}
              busy={busy}
              runtimeEnvironments={runtimeEnvironments}
              runtimeStatus={runtimeStatus}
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
          onCancelInstall={() => void cancelInstall()}
          onClose={close}
          onInspect={() => void inspect()}
          onInstall={(discardLocal) => void install(discardLocal)}
        />
      </DialogContent>
    </Dialog>
  )
}
