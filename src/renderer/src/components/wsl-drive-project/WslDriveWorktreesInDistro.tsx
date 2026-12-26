import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useWslHostsMovesPaused } from '../../runtime/hosts/wsl/use-wsl-hosts-enabled'

/** Names the workspaces to move first; only the click looks into the distro. */
export function WslDriveWorktreesInDistro({
  distro,
  paths: list,
  isDistroMissing,
  isChecking,
  onCheck
}: {
  distro: string
  paths: readonly string[]
  isDistroMissing: boolean
  isChecking: boolean
  onCheck: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isPaused = useWslHostsMovesPaused()
  const paths = list.join(', ')
  const text = isDistroMissing
    ? t(
        'wslDriveWorktreeMove.first.distroMissing',
        'Orca can’t find {{distro}}, so it can’t move these workspaces: {{paths}}. Make {{distro}} available again. If it is gone for good, set “Project runtime” above to Windows.',
        { distro, paths }
      )
    : isPaused
      ? t(
          'wslDriveWorktreeMove.first.paused',
          'Moving workspaces out of WSL is paused for now. Nothing was changed: {{paths}}',
          { paths }
        )
      : t(
          'wslDriveWorktreeMove.first.text',
          'These workspaces are inside {{distro}}, where Git for Windows can’t use them: {{paths}}',
          { distro, paths }
        )
  return (
    <div className="space-y-2 text-xs text-muted-foreground wrap-anywhere">
      <p>{text}</p>
      {isDistroMissing || isPaused ? null : (
        <Button type="button" variant="outline" size="sm" disabled={isChecking} onClick={onCheck}>
          {t('wslDriveWorktreeMove.first.check', 'Check if they can move')}
        </Button>
      )}
    </div>
  )
}
