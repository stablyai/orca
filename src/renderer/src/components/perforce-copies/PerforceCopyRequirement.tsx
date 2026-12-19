import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { DEV_DRIVE_SETUP_URL } from '../../../../shared/perforce/workspace-copy/workspace-copy-platform'

/**
 * What Perforce copies need, shown wherever they are made or configured: Orca also runs where they
 * cannot be made at all. `unavailableHere` is for a workspace whose computer is one of those.
 */
export function PerforceCopyRequirement({
  unavailableHere = false,
  showSetupLink = true
}: {
  unavailableHere?: boolean
  showSetupLink?: boolean
}) {
  const t = useTranslate()
  return (
    <div className="flex gap-1.5 text-xs text-muted-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0">
        <p>
          {unavailableHere
            ? t(
                'perforce.copies.unavailableHere',
                'This computer cannot make Perforce copies (they need a Dev Drive on Windows 11 24H2 or later, APFS on macOS, or Btrfs or XFS on Linux), so this workspace will share the project folder instead of getting its own copy.'
              )
            : t(
                'perforce.copies.requirement',
                'Perforce copies need a drive that clones files: a Dev Drive on Windows 11 24H2 or later, APFS on macOS, or Btrfs or XFS on Linux. Each copy clones the workspace, so it takes almost no extra space. Elsewhere a new workspace shares the project folder.'
              )}
        </p>
        {showSetupLink ? (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="-ml-2"
            onClick={(event) => openAppHttpLink(DEV_DRIVE_SETUP_URL, { event })}
          >
            {t('perforce.copies.setUpDevDrive', 'Set up a Dev Drive on Windows')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
