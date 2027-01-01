import { useState } from 'react'
import { Layers } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { multiRepoUpgradeBlockerCopy } from '@/lib/workspace/multi-repo-upgrade-blocker-copy'
import { applyMultiRepoProjectUpgradeResult } from '@/lib/workspace/project-group-upgrade'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'

export function MultiRepoUpgradeBanner({ group }: { group: ProjectGroup }): React.JSX.Element {
  const t = useTranslate()
  const [upgrading, setUpgrading] = useState(false)

  const handleUpgradeToMultiRepoProject = async (): Promise<void> => {
    if (upgrading) {
      return
    }
    setUpgrading(true)
    try {
      const result = await window.api.projectGroups.upgradeToMultiRepoProject({
        groupId: group.id
      })
      if (result.upgraded) {
        await applyMultiRepoProjectUpgradeResult(result)
        if (result.sessionRekeyFailed) {
          toast.warning(
            t(
              'settings.projectGroup.upgradedToMultiRepoSessionRekeyWarning',
              'Upgraded "{{name}}" to a Multi-Repo Project, but existing chats could not be re-linked yet. Restart Orca to finish linking them.',
              { name: group.name }
            )
          )
        } else {
          toast.success(
            t(
              'settings.projectGroup.upgradedToMultiRepo',
              'Upgraded "{{name}}" to a Multi-Repo Project',
              { name: group.name }
            )
          )
        }
      } else {
        toast.info(multiRepoUpgradeBlockerCopy(t, result.blocker, group.parentPath))
      }
      setUpgrading(false)
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
      setUpgrading(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 px-4 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <Layers className="size-3.5 text-muted-foreground" />
          <span>
            {t('settings.projectGroup.upgradeBannerTitle', 'Upgrade to Multi-Repo Project')}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.projectGroup.upgradeBannerDescription',
            'Convert this folder group into a single Multi-Repo Project with coordinated worktrees and unified Source Control. Your custom hooks and workspaces are preserved.'
          )}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={upgrading}
        onClick={() => void handleUpgradeToMultiRepoProject()}
      >
        {t('settings.projectGroup.upgradeButton', 'Upgrade to Multi-Repo Project')}
      </Button>
    </div>
  )
}
