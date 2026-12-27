import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS as flags } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { usePluginInstallTrust } from '../state/use-plugin-install-trust'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { localFolderTrustPrompt } from '@/store/plugins/installation/plugin-install-trust'

type PluginDevelopmentDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  paths: readonly string[]
  busy: boolean
  onChange: (paths: string[]) => Promise<void>
}

function saveErrorMessage(cause: unknown): string {
  console.warn('[plugins] development path update failed:', cause)
  return translate(
    'auto.components.settings.PluginDevelopmentSection.saveFailed',
    'Could not save development plugin paths.'
  )
}

/** Folders Orca loads plugins from while you build them; opened from the Plugins ⋯ menu. */
export function PluginDevelopmentDialog({
  open,
  onOpenChange,
  paths,
  busy,
  onChange
}: PluginDevelopmentDialogProps): React.JSX.Element {
  const t = useTranslate()
  const confirmTrust = usePluginInstallTrust(open)
  const pluginsBlocked = useOrcaTeamFeatureBlocked(flags.plugins)
  const memberSourcesBlocked = useOrcaTeamFeatureBlocked(flags.allowMemberSources)
  const teamBlocked = pluginsBlocked || memberSourcesBlocked
  const [pathInput, setPathInput] = useState('')
  const [error, setError] = useState<string | null>(null)

  const addPath = async (): Promise<void> => {
    if (teamBlocked) {
      return
    }
    const path = pathInput.trim()
    if (!path) {
      setError(
        t(
          'auto.components.settings.PluginDevelopmentSection.pathRequired',
          'Enter a plugin folder path.'
        )
      )
      return
    }
    setError(null)
    if (!(await confirmTrust(localFolderTrustPrompt('dev-folder', path)))) {
      return
    }
    try {
      await onChange([...paths, path])
      setPathInput('')
    } catch (cause) {
      setError(saveErrorMessage(cause))
    }
  }

  const removePath = async (index: number): Promise<void> => {
    setError(null)
    try {
      await onChange(paths.filter((_, pathIndex) => pathIndex !== index))
    } catch (cause) {
      setError(saveErrorMessage(cause))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.settings.PluginDevelopmentSection.dialogTitle',
              'Development folders'
            )}
          </DialogTitle>
          <DialogDescription>
            {teamBlocked
              ? t(
                  'auto.components.settings.PluginDevelopmentSection.teamDisabled',
                  'Development folders are turned off by your team.'
                )
              : t(
                  'auto.components.settings.PluginDevelopmentSection.reviewHelp',
                  'Reviewed once. Later code edits run without asking.'
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {paths.map((path, index) => (
            <div key={`${path}-${index}`} className="flex min-w-0 items-center gap-2">
              <span
                className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted/30 px-2.5 py-1.5 font-mono text-xs"
                title={path}
              >
                {path}
              </span>
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void removePath(index)}
              >
                {t('auto.components.settings.PluginDevelopmentSection.remove', 'Remove')}
              </Button>
            </div>
          ))}
          <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void addPath()
            }}
          >
            <Label htmlFor="plugin-development-path" className="sr-only">
              {t(
                'auto.components.settings.PluginDevelopmentSection.pathLabel',
                'Development plugin folder path'
              )}
            </Label>
            <Input
              id="plugin-development-path"
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              className="h-8 min-w-0 font-mono text-xs"
              placeholder={t(
                'auto.components.settings.PluginDevelopmentSection.placeholder',
                'Path to a plugin folder'
              )}
              spellCheck={false}
              disabled={teamBlocked}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'plugin-development-path-error' : undefined}
            />
            <Button type="submit" variant="outline" size="sm" disabled={busy || teamBlocked}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {t('auto.components.settings.PluginDevelopmentSection.add', 'Add path')}
            </Button>
          </form>
          {error ? (
            <p id="plugin-development-path-error" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
