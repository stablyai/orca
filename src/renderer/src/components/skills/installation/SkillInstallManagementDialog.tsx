import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from '@/components/ui/dialog'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  ManagedSkillInstall,
  SkillInstallResult
} from '#shared/skills/installation/skill-install-contract'
import type { SkillBundleInstallResult } from '#shared/skills/installation/skill-bundle-install-contract'
import type { SkillCloudPackageDetails } from '#shared/skills/sharing/skill-cloud-contract'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import { skillInstallManagementCopy } from './skill-install-management-copy'
import { useSkillInstallProgress } from './skill-install-progress-state'
import {
  managedRemovalKeptForHost,
  summarizeManagedSkillRemoval
} from './skill-managed-removal-summary'
import {
  groupManagedSkillInstalls,
  groupVersion,
  type SkillManagedInstallGroup
} from './skill-managed-install-groups'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { SkillInstallManagementDialogContent } from './SkillInstallManagementDialogContent'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'

export function SkillInstallManagementDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const copy = skillInstallManagementCopy(t)
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const [environmentId, setEnvironmentId] = useState('local')
  const [installs, setInstalls] = useState<ManagedSkillInstall[]>([])
  const [selectedKey, setSelectedKey] = useState('')
  const [details, setDetails] = useState<SkillCloudPackageDetails | null>(null)
  const [versionId, setVersionId] = useState('')
  const [loadingInstalls, setLoadingInstalls] = useState(false)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [result, setResult] = useState<SkillInstallResult | null>(null)
  const [bundleResult, setBundleResult] = useState<SkillBundleInstallResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [installingSkills, setInstallingSkills] = useState<string[]>([])
  const installProgress = useSkillInstallProgress(open)
  const loadGeneration = useRef(0)
  const detailGeneration = useRef(0)

  const groups = useMemo(() => groupManagedSkillInstalls(installs), [installs])
  const selected = useMemo(
    () => groups.find((group) => group.key === selectedKey) ?? null,
    [groups, selectedKey]
  )
  const selectedInstall = selected?.installs[0] ?? null
  // Not the row's key: an upgrade changes the version in it and can split the row while it runs.
  const selectedSkills = (selected?.installs ?? []).map((install) =>
    JSON.stringify([environmentId, install.destinationIdentity, install.packageId, install.name])
  )

  const load = useCallback(async (): Promise<void> => {
    const generation = ++loadGeneration.current
    detailGeneration.current += 1
    if (!open) {
      return
    }
    setLoadingInstalls(true)
    setLoadingDetails(false)
    setError(null)
    try {
      const operation = await window.api.skills.listManagedInstalls(
        environmentId === 'local' ? undefined : environmentId
      )
      if (generation !== loadGeneration.current) {
        return
      }
      if (operation.status !== 'ok') {
        setError(operation.message)
        return
      }
      setInstalls(operation.value)
      setSelectedKey('')
      setDetails(null)
      setVersionId('')
      setBundleResult(null)
      setNotice(null)
    } catch (cause) {
      if (generation !== loadGeneration.current) {
        return
      }
      console.warn('[skills] managed install listing failed:', cause)
      setError(
        translate(
          'auto.components.skills.install.inspectManagedFailed',
          'Orca could not inspect managed installs on this machine.'
        )
      )
    } finally {
      if (generation === loadGeneration.current) {
        setLoadingInstalls(false)
      }
    }
  }, [environmentId, open])

  useEffect(() => {
    void load()
  }, [load])

  const selectInstall = async (group: SkillManagedInstallGroup): Promise<void> => {
    const generation = ++detailGeneration.current
    setSelectedKey(group.key)
    setDetails(null)
    setVersionId('')
    setLoadingDetails(true)
    setError(null)
    setNotice(null)
    setResult(null)
    setBundleResult(null)
    setConfirmRemove(false)
    try {
      const operation = await window.api.skills.getPackage(group.packageId)
      if (generation !== detailGeneration.current) {
        return
      }
      if (operation.status !== 'ok') {
        setError(
          operation.status === 'reconnect-required'
            ? t(
                'auto.components.skills.install.reconnectForVersionHistory',
                'Reconnect your Orca account to load version history.'
              )
            : operation.message
        )
        return
      }
      setDetails(operation.value)
      setVersionId(operation.value.versions[0]?.versionId ?? '')
    } catch (cause) {
      if (generation !== detailGeneration.current) {
        return
      }
      console.warn('[skills] package history failed:', cause)
      setError(
        t(
          'auto.components.skills.install.versionHistoryUnavailable',
          'Version history is unavailable for this skill.'
        )
      )
    } finally {
      if (generation === detailGeneration.current) {
        setLoadingDetails(false)
      }
    }
  }

  const collapse = (): void => {
    detailGeneration.current += 1
    setLoadingDetails(false)
    setSelectedKey('')
    setDetails(null)
    setVersionId('')
    setResult(null)
    setBundleResult(null)
    setConfirmRemove(false)
  }

  const installVersion = async (discardLocal = false): Promise<void> => {
    const version = groupVersion(selected?.packageId, versionId, details?.versions)
    if (!selected || !selectedInstall || !version) {
      return
    }
    setMutating(true)
    setError(null)
    setNotice(null)
    setResult(null)
    setBundleResult(null)
    const generation = detailGeneration.current
    const operationId = createBrowserUuid()
    setInstallingSkills(selectedSkills)
    installProgress.begin(operationId)
    try {
      const bundleManifest =
        version.manifest && 'skills' in version.manifest ? version.manifest : null
      if (bundleManifest) {
        const installedNames = new Set(selected.installs.map((install) => install.name))
        const selectedSkills = bundleManifest.skills.filter((skill) =>
          installedNames.has(skill.name)
        )
        if (selectedSkills.length === 0) {
          setError(
            t(
              'auto.components.skills.install.bundleSkillsMissing',
              'This version does not contain any of the installed bundle skills.'
            )
          )
          return
        }
        const operation = await window.api.skills.installBundlePackageVersion({
          packageId: selected.packageId,
          versionId,
          operationId,
          ...(environmentId === 'local' ? {} : { environmentId }),
          selectedSkillIds: selectedSkills.map((skill) => skill.id),
          ...(selectedInstall.providers ? { providers: selectedInstall.providers } : {}),
          destination: selected.destination,
          ...(discardLocal
            ? {
                conflictDecisions: selectedSkills.map((skill) => ({
                  skillId: skill.id,
                  resolution: 'replace-and-discard-local' as const
                }))
              }
            : {})
        })
        if (
          operation.status === 'ok' &&
          !['failed', 'cancelled'].includes(operation.value.status)
        ) {
          notifyInstalledAgentSkillsChanged()
        }
        if (generation !== detailGeneration.current || operation.status === 'cancelled') {
          return
        }
        if (operation.status !== 'ok') {
          setError(
            operation.status === 'reconnect-required'
              ? t(
                  'auto.components.skills.install.reconnectBeforeVersionChange',
                  'Reconnect your Orca account before changing versions.'
                )
              : operation.message
          )
          return
        }
        setBundleResult(operation.value)
        if (operation.value.status === 'complete') {
          await load()
        }
        return
      }
      const operation = await window.api.skills.installPackageVersion({
        packageId: selected.packageId,
        versionId,
        operationId,
        ...(environmentId === 'local' ? {} : { environmentId }),
        destination: selected.destination,
        ...(selectedInstall.providers ? { providers: selectedInstall.providers } : {}),
        ...(discardLocal ? { conflictResolution: 'replace-and-discard-local' } : {})
      })
      if (operation.status === 'cancelled') {
        const { name, packageDigest } = version
        setResult({ operationId, name, packageDigest, status: 'cancelled', placements: [] })
        return
      }
      if (operation.status !== 'ok') {
        setError(
          operation.status === 'reconnect-required'
            ? t(
                'auto.components.skills.install.reconnectBeforeVersionChange',
                'Reconnect your Orca account before changing versions.'
              )
            : operation.message
        )
        return
      }
      setResult(operation.value)
      if (!['conflict', 'failed', 'cancelled'].includes(operation.value.status)) {
        notifyInstalledAgentSkillsChanged()
        if (operation.value.status !== 'partial') {
          await load()
        }
      }
    } catch (cause) {
      if (generation !== detailGeneration.current) {
        return
      }
      console.warn('[skills] version installation failed:', cause)
      setError(
        t(
          'auto.components.skills.install.versionVerificationFailed',
          'Orca could not verify the requested version.'
        )
      )
    } finally {
      installProgress.finish()
      setMutating(false)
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

  const remove = async (discardLocal = false): Promise<void> => {
    if (!selected) {
      return
    }
    if (!confirmRemove && !discardLocal) {
      setConfirmRemove(true)
      return
    }
    setMutating(true)
    setError(null)
    setNotice(null)
    setBundleResult(null)
    try {
      const targets = selected.installs
      const removals = targets.map((install) =>
        window.api.skills.removeInstall({
          ...(environmentId === 'local' ? {} : { environmentId }),
          name: install.name,
          destination: install.destination,
          ...(discardLocal ? { conflictResolution: 'replace-and-discard-local' as const } : {})
        })
      )
      // One rejection must not unlock the dialog while other removals still run.
      const settled = await Promise.allSettled(removals)
      const operations = settled.flatMap((operation) =>
        operation.status === 'fulfilled' ? [operation.value] : []
      )
      const rejected = settled.filter((operation) => operation.status === 'rejected')
      for (const { reason } of rejected) {
        console.warn('[skills] managed removal failed:', reason)
      }
      const failed = rejected.length > 0
      const unsupported = operations.find((operation) => operation.status === 'unsupported')
      const summary = summarizeManagedSkillRemoval(operations, selected.installs.length)
      const complete = summary.complete && !failed && !unsupported
      const hideRemoved = (failed || unsupported) && summary.lastResult?.status === 'removed'
      setResult(hideRemoved ? null : summary.lastResult)
      setNotice(summary.notice)
      // A partial removal also deletes the receipt, but the summary only counts `removed`.
      const receiptsChanged = operations.some(
        (operation) =>
          operation.status === 'ok' &&
          (operation.value.status === 'removed' || operation.value.status === 'partial')
      )
      if (receiptsChanged) {
        notifyInstalledAgentSkillsChanged()
      }
      const kept = operations.find((operation) => operation.status === 'kept-for-host')
      if (complete || kept || receiptsChanged) {
        await load()
      }
      // load() clears the notice; only a mixed removal still needs it.
      if (!complete && !kept) {
        setNotice(summary.notice)
      }
      if (kept?.status === 'kept-for-host') {
        setError(managedRemovalKeptForHost(kept, t))
      }
      if (failed) {
        setError(
          t(
            'auto.components.skills.install.removeFailed',
            'Orca could not safely remove this skill.'
          )
        )
      } else if (unsupported) {
        setError(unsupported.message)
      }
    } catch (cause) {
      console.warn('[skills] managed removal failed:', cause)
      setError(
        t('auto.components.skills.install.removeFailed', 'Orca could not safely remove this skill.')
      )
    } finally {
      setMutating(false)
    }
  }

  const resetSelection = (): void => {
    detailGeneration.current += 1
    setLoadingDetails(false)
    setSelectedKey('')
    setDetails(null)
    setVersionId('')
    setConfirmRemove(false)
    setError(null)
    setNotice(null)
    setResult(null)
    setBundleResult(null)
  }

  const changeEnvironment = (nextEnvironmentId: string): void => {
    if (mutating || nextEnvironmentId === environmentId) {
      return
    }
    resetSelection()
    setInstalls([])
    setEnvironmentId(nextEnvironmentId)
  }

  const close = (): void => {
    loadGeneration.current += 1
    setLoadingInstalls(false)
    resetSelection()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !mutating && close()}>
      <SkillInstallManagementDialogContent
        bundleResult={bundleResult}
        busy={mutating || loadingInstalls || loadingDetails}
        closingDisabled={mutating}
        confirmRemove={confirmRemove}
        copy={copy}
        details={details}
        environmentId={environmentId}
        error={error}
        groups={groups}
        installs={installs}
        installActive={
          Boolean(installProgress.activeOperationId) &&
          selectedSkills.some((skill) => installingSkills.includes(skill))
        }
        loading={loadingInstalls}
        machineSelectDisabled={mutating}
        notice={notice}
        progressLabel={installProgress.phaseLabel}
        result={result}
        runtimeEnvironments={runtimeEnvironments}
        selectedKey={selectedKey}
        versionId={versionId}
        onCancelInstall={() => void cancelInstall()}
        onClose={close}
        onEnvironmentChange={changeEnvironment}
        onInstall={(discardLocal) => void installVersion(discardLocal)}
        onOpenChange={(group, next) => (next ? void selectInstall(group) : collapse())}
        onRemove={(discardLocal) => void remove(discardLocal)}
        onSendToMachine={(shareId) => {
          close()
          useAppStore.getState().openSkillShare(shareId)
        }}
        onVersionChange={(next) => {
          detailGeneration.current += 1
          setResult(null)
          setBundleResult(null)
          setError(null)
          setNotice(null)
          setVersionId(next)
        }}
      />
    </Dialog>
  )
}
