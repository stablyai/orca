import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type {
  ManagedSkillInstall,
  SkillInstallResult
} from '#shared/skills/installation/skill-install-contract'
import type { SkillBundleInstallResult } from '#shared/skills/installation/skill-bundle-install-contract'
import type { SkillCloudPackageDetails } from '#shared/skills/sharing/skill-cloud-contract'
import type { skillInstallManagementCopy } from './skill-install-management-copy'
import { skillInstallResultLabel } from './skill-install-result-label'
import { SkillInstallMachineSelect } from './SkillInstallMachineSelect'
import { SkillInstallManagementStatus } from './SkillInstallManagementStatus'
import { SkillManagedInstallRow } from './SkillManagedInstallRow'
import type { SkillManagedInstallGroup } from './skill-managed-install-groups'
import { useTranslate } from '@/i18n/use-translate'

type SkillInstallManagementDialogContentProps = {
  bundleResult: SkillBundleInstallResult | null
  busy: boolean
  closingDisabled: boolean
  confirmRemove: boolean
  copy: ReturnType<typeof skillInstallManagementCopy>
  details: SkillCloudPackageDetails | null
  environmentId: string
  error: string | null
  groups: SkillManagedInstallGroup[]
  installs: ManagedSkillInstall[]
  installActive: boolean
  loading: boolean
  machineSelectDisabled: boolean
  notice: string | null
  result: SkillInstallResult | null
  progressLabel: string | null
  runtimeEnvironments: readonly { id: string; name: string }[]
  selectedKey: string
  versionId: string
  onCancelInstall: () => void
  onClose: () => void
  onEnvironmentChange: (value: string) => void
  onInstall: (discardLocal?: boolean) => void
  onOpenChange: (group: SkillManagedInstallGroup, open: boolean) => void
  onRemove: (discardLocal?: boolean) => void
  onSendToMachine: (shareId: string) => void
  onVersionChange: (versionId: string) => void
}

export function SkillInstallManagementDialogContent({
  bundleResult,
  busy,
  closingDisabled,
  confirmRemove,
  copy,
  details,
  environmentId,
  error,
  groups,
  installs,
  installActive,
  loading,
  machineSelectDisabled,
  notice,
  progressLabel,
  result,
  runtimeEnvironments,
  selectedKey,
  versionId,
  onCancelInstall,
  onClose,
  onEnvironmentChange,
  onInstall,
  onOpenChange,
  onRemove,
  onSendToMachine,
  onVersionChange
}: SkillInstallManagementDialogContentProps): React.JSX.Element {
  const t = useTranslate()
  const destructiveConflict =
    result?.status === 'conflict' ||
    Boolean(
      groups
        .find((group) => group.key === selectedKey)
        ?.installs.some((install) => install.state === 'modified')
    )
  const bundleIncomplete = bundleResult?.status === 'failed' || bundleResult?.status === 'partial'
  const bundleSkillsInstalled = bundleResult?.skills.every((skill) =>
    ['installed', 'updated', 'unchanged'].includes(skill.status)
  )
  const bundleStatus = bundleSkillsInstalled ? ('partial' as const) : ('failed' as const)
  const statusResult = result ?? (bundleIncomplete ? { status: bundleStatus } : null)

  return (
    <DialogContent className="max-h-[calc(100vh-3rem)] overflow-x-hidden overflow-y-auto scrollbar-sleek sm:max-w-2xl [&>*]:min-w-0">
      <DialogHeader>
        <DialogTitle>{copy.title}</DialogTitle>
        <DialogDescription>{copy.description}</DialogDescription>
      </DialogHeader>
      <SkillInstallMachineSelect
        value={environmentId}
        onChange={onEnvironmentChange}
        localLabel={copy.localMachine}
        environments={runtimeEnvironments}
        // Cancel and post-mutation reloads target the active machine, so keep it fixed while mutating.
        disabled={machineSelectDisabled}
      />
      {loading && installs.length === 0 ? (
        <Loader2 className="mx-auto size-5 animate-spin" />
      ) : null}
      {!loading && !error && installs.length === 0 ? (
        <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">
          {copy.noInstalls}
        </p>
      ) : null}
      {groups.length > 0 ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {groups.map((group) => (
            <SkillManagedInstallRow
              key={group.key}
              group={group}
              open={selectedKey === group.key}
              details={selectedKey === group.key ? details : null}
              versionId={selectedKey === group.key ? versionId : ''}
              busy={busy}
              mutating={closingDisabled}
              confirmRemove={selectedKey === group.key && confirmRemove}
              installActive={selectedKey === group.key && installActive}
              editedWarning={selectedKey === group.key && destructiveConflict}
              bundleResult={selectedKey === group.key ? bundleResult : null}
              result={selectedKey === group.key ? result : null}
              onOpenChange={(next) => onOpenChange(group, next)}
              onVersionChange={onVersionChange}
              onInstall={onInstall}
              onCancelInstall={onCancelInstall}
              onSendToMachine={onSendToMachine}
              onRemove={onRemove}
            />
          ))}
        </ul>
      ) : null}
      <SkillInstallManagementStatus
        resultLabel={statusResult ? skillInstallResultLabel(statusResult, t) : null}
        progressLabel={progressLabel}
        error={error}
        notice={notice}
      />
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={closingDisabled}>
          {copy.close}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
