import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { DiscoveredSkill } from '../../../../shared/skills/discovery/skills'

const SkillShareDialog = lazyWithRetry(() =>
  import('./sharing/SkillShareDialog').then((m) => ({ default: m.SkillShareDialog }))
)
const SkillInstallDialog = lazyWithRetry(() =>
  import('./installation/SkillInstallDialog').then((m) => ({ default: m.SkillInstallDialog }))
)
const SkillInstallManagementDialog = lazyWithRetry(() =>
  import('./installation/SkillInstallManagementDialog').then((m) => ({
    default: m.SkillInstallManagementDialog
  }))
)

export function SkillsPageDialogs({
  shareSkills,
  installLink,
  installOpen,
  managementOpen,
  onCloseShare,
  onInstallOpenChange,
  onManagementOpenChange
}: {
  shareSkills: DiscoveredSkill[]
  installLink: string
  installOpen: boolean
  managementOpen: boolean
  onCloseShare: () => void
  onInstallOpenChange: (open: boolean) => void
  onManagementOpenChange: (open: boolean) => void
}): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      {shareSkills.length > 0 ? (
        <SkillShareDialog
          skills={shareSkills}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              onCloseShare()
            }
          }}
        />
      ) : null}
      {installOpen ? (
        <SkillInstallDialog
          key={installLink || 'manual-install'}
          open
          initialLink={installLink}
          onOpenChange={onInstallOpenChange}
        />
      ) : null}
      {managementOpen ? (
        <SkillInstallManagementDialog open onOpenChange={onManagementOpenChange} />
      ) : null}
    </Suspense>
  )
}
