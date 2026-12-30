import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import { SKILL_BUNDLE_INSTALL_CAPABILITY } from '../../../../../shared/skills/capabilities/skill-install-capability'
import type { SkillCloudVersion } from '../../../../../shared/skills/sharing/skill-cloud-contract'
import type {
  SkillBundleInstallPreview,
  SkillBundleInstallResult
} from '../../../../../shared/skills/installation/skill-bundle-install-contract'
import type { SkillInstallDestination } from '../../../../../shared/skills/installation/skill-install-contract'
import { SkillBundleInstallOutcome } from './SkillBundleInstallOutcome'
import { SkillInstallHostBlockNotice } from './SkillInstallHostBlockNotice'
import { SkillBundleInstallReview } from './SkillBundleInstallReview'
import { useSkillInstallHostBlock } from './use-skill-install-host-block'
import { SkillInstallTargetFields } from './SkillInstallTargetFields'
import { defaultSelectedSkillProviders } from './skill-install-provider-groups'
import {
  installSkillsActionLabel,
  retrySkillsActionLabel
} from '../presentation/skill-display-labels'
import { useSkillInstallDetectedAgents } from './use-skill-install-detected-agents'
import type { SkillInstallProviderId } from '../../../../../shared/skills/installation/skill-install-providers'
import { skillInstallWorkspaceChoices } from './skill-install-workspace-choices'
import { useSkillInstallProgress } from './skill-install-progress-state'
import { useTranslate } from '@/i18n/use-translate'
import { checklistItemsFromVersion } from './skill-package-checklist-items'
import { summarizeSkillInstallRisk } from './skill-package-install-risk'
import { retryableSkillIds } from './skill-bundle-retry-selection'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useFoldersOnOffer } from '@/store/workspaces/catalog/folders-on-offer'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

type BundleVersion = SkillCloudVersion & {
  manifest: Extract<SkillCloudVersion['manifest'], { skills: unknown }>
}

const CONFLICT_STATES = new Set(['modified', 'unowned', 'external-link', 'name-collision'])

function sameSelection(preview: SkillBundleInstallPreview, selected: ReadonlySet<string>): boolean {
  return (
    preview.skills.length === selected.size &&
    preview.skills.every((skill) => selected.has(skill.id))
  )
}

export function SkillBundleInstallFlow(props: {
  shareId: string
  version: BundleVersion
  hasManualLink: boolean
  onClose(): void
  onBusyChange(busy: boolean): void
  onDirtyChange(dirty: boolean): void
}): React.JSX.Element {
  const { onDirtyChange } = props
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatus = useRuntimeStatusByEnvironmentId()
  const worktreesByRepo = useAppStore((state) => selectWorktreesByRepo(state))
  const repos = useAppStoreKey('repos')
  const folderWorkspaces = useFoldersOnOffer()
  const allSkillIds = useMemo(
    () => props.version.manifest.skills.map((skill) => skill.id),
    [props.version.manifest.skills]
  )
  const [selectedSkillIds, setSelectedSkillIds] = useState(() => new Set(allSkillIds))
  const [replaceSkillIds, setReplaceSkillIds] = useState<Set<string>>(() => new Set())
  const [destinationPreview, setDestinationPreview] = useState<SkillBundleInstallPreview | null>(
    null
  )
  const [result, setResult] = useState<SkillBundleInstallResult | null>(null)
  const [environmentId, setEnvironmentId] = useState('local')
  const [scope, setScope] = useState<'global' | 'workspace'>('global')
  // Null follows detection as targets change; storing the derived default would freeze the first machine’s choice.
  const [providerChoice, setProviderChoice] = useState<Set<SkillInstallProviderId> | null>(null)
  const [workspace, setWorkspace] = useState('')
  const [executionTarget, setExecutionTarget] = useState<{ kind: 'wsl'; distro: string } | null>(
    null
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const installProgress = useSkillInstallProgress()
  const hostBlock = useSkillInstallHostBlock(environmentId)
  const detectedAgents = useSkillInstallDetectedAgents({
    environmentId,
    wslDistro: executionTarget?.distro ?? null
  })
  const defaultProviders = defaultSelectedSkillProviders(detectedAgents)
  const providers = providerChoice ?? defaultProviders
  const hasUnsavedDraft =
    !result &&
    (props.hasManualLink ||
      selectedSkillIds.size !== allSkillIds.length ||
      replaceSkillIds.size > 0 ||
      environmentId !== 'local' ||
      scope !== 'global' ||
      executionTarget !== null ||
      (providerChoice !== null &&
        (providerChoice.size !== defaultProviders.size ||
          [...providerChoice].some((id) => !defaultProviders.has(id)))))

  useEffect(() => {
    onDirtyChange(hasUnsavedDraft)
    return () => onDirtyChange(false)
  }, [hasUnsavedDraft, onDirtyChange])
  const riskSummary = useMemo(
    () => summarizeSkillInstallRisk(checklistItemsFromVersion(props.version), selectedSkillIds),
    [props.version, selectedSkillIds]
  )

  const workspaceChoices = useMemo(
    () => skillInstallWorkspaceChoices({ environmentId, folderWorkspaces, repos, worktreesByRepo }),
    [environmentId, folderWorkspaces, repos, worktreesByRepo]
  )

  const resetPreview = (): void => {
    setDestinationPreview(null)
    setReplaceSkillIds(new Set())
  }

  const destination = (): SkillInstallDestination | null => {
    const choice = workspaceChoices.find((candidate) => candidate.id === workspace)
    if (scope === 'workspace' && !choice) {
      return null
    }
    if (scope === 'workspace') {
      return choice?.kind === 'worktree'
        ? { scope: 'workspace', worktreeId: choice.id }
        : { scope: 'workspace', folderWorkspaceId: choice!.id }
    }
    return { scope: 'global', ...(executionTarget ? { executionTarget } : {}) }
  }

  const install = async (
    requestedIds: ReadonlySet<string> = selectedSkillIds,
    reusePreview = true
  ): Promise<void> => {
    const target = destination()
    if (!target || requestedIds.size === 0) {
      setError(
        target
          ? t('auto.components.skills.install.selectSkill', 'Select at least one skill.')
          : t('auto.components.skills.install.chooseWorkspace', 'Choose a workspace.')
      )
      return
    }
    setBusy(true)
    props.onBusyChange(true)
    setError(null)
    try {
      const selectedSkills = props.version.manifest.skills
        .filter((skill) => requestedIds.has(skill.id))
        .map((skill) => ({ id: skill.id, name: skill.name, digest: skill.digest }))
      let checked =
        reusePreview && destinationPreview && sameSelection(destinationPreview, requestedIds)
          ? destinationPreview
          : null
      if (!checked) {
        const operation = await window.api.skills.previewBundleInstall({
          ...(environmentId === 'local' ? {} : { environmentId }),
          package: {
            packageId: props.version.packageId,
            versionId: props.version.versionId,
            bundleDigest: props.version.manifest.bundleDigest,
            archiveSha256: props.version.archiveSha256,
            compressedBytes: props.version.compressedBytes
          },
          selectedSkills,
          destination: target
        })
        if (operation.status === 'unsupported') {
          setError(operation.message)
          return
        }
        checked = operation.value
        setDestinationPreview(checked)
        if (checked.skills.some((skill) => CONFLICT_STATES.has(skill.currentState))) {
          setReplaceSkillIds(new Set())
          if (result) {
            setSelectedSkillIds(new Set(requestedIds))
            setResult(null)
          }
          return
        }
      }
      const operationId = createBrowserUuid()
      installProgress.begin(operationId)
      const operation = await window.api.skills.installBundleShare({
        shareId: props.shareId,
        versionId: props.version.versionId,
        operationId,
        ...(environmentId === 'local' ? {} : { environmentId }),
        selectedSkillIds: [...requestedIds],
        destination: target,
        providers: [...providers],
        conflictDecisions: checked.skills
          .filter((skill) => CONFLICT_STATES.has(skill.currentState))
          .map((skill) => ({
            skillId: skill.id,
            resolution: replaceSkillIds.has(skill.id)
              ? ('replace-and-discard-local' as const)
              : ('keep-local' as const)
          }))
      })
      if (operation.status === 'cancelled') {
        setResult({
          operationId,
          packageId: checked.packageId,
          versionId: checked.versionId,
          bundleDigest: checked.bundleDigest,
          status: 'cancelled',
          skills: selectedSkills.map(({ id, name, digest }) => ({
            skillId: id,
            name,
            digest,
            status: 'cancelled',
            placements: [],
            errorCategory: 'skill-install-cancelled'
          }))
        })
      } else if (operation.status === 'unsupported') {
        setError(operation.message)
      } else if (operation.status !== 'ok') {
        setError(
          operation.status === 'reconnect-required'
            ? t(
                'auto.components.skills.install.reconnectBeforeInstalling',
                'Reconnect your Orca account before installing.'
              )
            : operation.message
        )
      } else {
        setResult(operation.value)
        if (
          operation.value.skills.some((skill) =>
            ['installed', 'updated', 'unchanged'].includes(skill.status)
          )
        ) {
          notifyInstalledAgentSkillsChanged()
        }
      }
    } catch (cause) {
      console.warn('[skills] bundle install failed:', cause)
      setError(
        t(
          'auto.components.skills.install.bundleVerificationFailed',
          'Installation failed before Orca could verify the requested bundle.'
        )
      )
    } finally {
      installProgress.finish()
      setBusy(false)
      props.onBusyChange(false)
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

  const retryIds = retryableSkillIds(result)

  return (
    <>
      {result ? (
        <SkillBundleInstallOutcome result={result} />
      ) : (
        <SkillBundleInstallReview
          version={props.version}
          selectedSkillIds={selectedSkillIds}
          destinationPreview={destinationPreview}
          replaceSkillIds={replaceSkillIds}
          riskSummary={riskSummary}
          busy={busy}
          onToggleSkill={(id, selected) => {
            setSelectedSkillIds((current) => {
              const next = new Set(current)
              if (selected) {
                next.add(id)
              } else {
                next.delete(id)
              }
              return next
            })
            resetPreview()
          }}
          onToggleAll={(selected) => {
            setSelectedSkillIds(new Set(selected ? allSkillIds : []))
            resetPreview()
          }}
          onToggleReplace={(id, replace) =>
            setReplaceSkillIds((current) => {
              const next = new Set(current)
              if (replace) {
                next.add(id)
              } else {
                next.delete(id)
              }
              return next
            })
          }
        >
          <SkillInstallTargetFields
            environmentId={environmentId}
            onEnvironmentChange={(value) => {
              setEnvironmentId(value)
              resetPreview()
            }}
            scope={scope}
            onScopeChange={(value) => {
              setScope(value)
              resetPreview()
            }}
            workspace={workspace}
            onWorkspaceChange={(value) => {
              setWorkspace(value)
              resetPreview()
            }}
            executionTarget={executionTarget}
            onExecutionTargetChange={(value) => {
              setExecutionTarget(value)
              resetPreview()
            }}
            providers={providers}
            detectedAgents={detectedAgents}
            onProvidersChange={setProviderChoice}
            busy={busy}
            runtimeEnvironments={runtimeEnvironments}
            runtimeStatus={runtimeStatus}
            hostBlock={hostBlock}
            onLeave={props.onClose}
            workspaceChoices={workspaceChoices}
            requiredCapability={SKILL_BUNDLE_INSTALL_CAPABILITY}
          />
        </SkillBundleInstallReview>
      )}
      {hostBlock && retryIds.size ? (
        <SkillInstallHostBlockNotice block={hostBlock} busy={busy} onLeave={props.onClose} />
      ) : null}
      {error ? (
        <p className="text-xs text-destructive wrap-anywhere" role="alert">
          {error}
        </p>
      ) : null}
      {installProgress.phaseLabel ? (
        <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
          {installProgress.phaseLabel}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={props.onClose} disabled={busy}>
          {t('auto.components.skills.SkillBundleInstallFlow.01c5a13e01', 'Close')}
        </Button>
        {busy && installProgress.activeOperationId ? (
          <Button type="button" variant="secondary" onClick={() => void cancelInstall()}>
            {t('auto.components.skills.SkillBundleInstallFlow.01c5a13e02', 'Cancel installation')}
          </Button>
        ) : null}
        {!result || retryIds.size ? (
          <Button
            type="button"
            disabled={
              busy ||
              hostBlock !== null ||
              (!result && (!selectedSkillIds.size || (scope === 'workspace' && !workspace)))
            }
            onClick={() => void (result ? install(retryIds, false) : install())}
            className="w-40"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
            {busy
              ? t('auto.components.skills.SkillBundleInstallFlow.01c5a13e03', 'Installing…')
              : result
                ? retrySkillsActionLabel(retryIds.size, t)
                : installSkillsActionLabel(selectedSkillIds.size, t)}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  )
}
