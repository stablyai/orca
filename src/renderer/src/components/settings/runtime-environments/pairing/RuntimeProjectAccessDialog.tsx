import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeAccessGrant } from '../../../../../../shared/remote-runtime/host-catalog/runtime-access-grants'
import {
  sameProjectAccess,
  type RuntimeProjectAccess
} from '../../../../../../shared/remote-runtime/pairing/runtime-project-access'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DialogCancel } from '../../../ui/dialog-parts'
import {
  isProjectAccessComplete,
  RuntimeProjectAccessPicker,
  type ShareableProject
} from './RuntimeProjectAccessPicker'

type RuntimeProjectAccessDialogProps = {
  grant: RuntimeAccessGrant
  grantName: string
  projects: readonly ShareableProject[]
  onClose: () => void
  // The saved access, or null when the link was already revoked.
  onSaved: (projectAccess: RuntimeProjectAccess | null) => void
}

type SaveOutcome =
  | { kind: 'updated' | 'gone' | 'limited' }
  | { kind: 'failed'; message: string | null }

// Outside the component: the React compiler can't lower a try inside it.
async function saveProjectAccess(
  deviceId: string,
  projectAccess: RuntimeProjectAccess
): Promise<SaveOutcome> {
  try {
    const result = await window.api.mobile.updateRuntimeAccess({ deviceId, projectAccess })
    if (result.limitedByCreator) {
      return { kind: 'limited' }
    }
    return { kind: result.updated ? 'updated' : 'gone' }
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : null }
  }
}

/** Edits an existing link's projects; the host disconnects its open sessions so they reconnect under the new access. */
export function RuntimeProjectAccessDialog({
  grant,
  grantName,
  projects,
  onClose,
  onSaved
}: RuntimeProjectAccessDialogProps): React.JSX.Element {
  const t = useTranslate()
  // A link paired before project sharing has full access until the owner picks projects.
  const current: RuntimeProjectAccess = grant.projectAccess ?? { kind: 'all' }
  const [draft, setDraft] = useState<RuntimeProjectAccess>(current)
  const [saving, setSaving] = useState(false)
  const unchanged =
    grant.projectAccess !== undefined && sameProjectAccess(draft, grant.projectAccess)

  const save = async (): Promise<void> => {
    setSaving(true)
    const outcome = await saveProjectAccess(grant.deviceId, draft)
    setSaving(false)
    if (outcome.kind === 'failed') {
      toast.error(
        outcome.message ??
          t(
            'auto.components.settings.RuntimeProjectAccessDialog.failed',
            'Failed to update access.'
          )
      )
      return
    }
    if (outcome.kind === 'limited') {
      toast.error(
        t(
          'auto.components.settings.RuntimeProjectAccessDialog.limitedByCreator',
          'The link this one was created from reaches fewer projects. Edit that link first.'
        )
      )
      return
    }
    if (outcome.kind === 'updated') {
      toast.success(
        t('auto.components.settings.RuntimeProjectAccessDialog.saved', 'Access updated.')
      )
    } else {
      toast.error(
        t(
          'auto.components.settings.RuntimeProjectAccessDialog.gone',
          'This link was already revoked.'
        )
      )
    }
    onSaved(outcome.kind === 'updated' ? draft : null)
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="form" surface="security" busy={saving}>
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.settings.RuntimeProjectAccessDialog.title',
              'Edit access for {{name}}',
              { name: grantName }
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.RuntimeProjectAccessDialog.description',
              'Saving disconnects anyone using this link. They reconnect with the new access.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RuntimeProjectAccessPicker
          idPrefix={`runtime-access-${grant.deviceId}`}
          projects={projects}
          value={draft}
          onChange={setDraft}
          disabled={saving}
        />
        <DialogFooter>
          <DialogCancel />
          <Button
            type="button"
            size="sm"
            onClick={() => void save()}
            disabled={saving || unchanged || !isProjectAccessComplete(draft)}
          >
            {saving ? <Loader2 className="animate-spin" /> : null}
            {t('auto.components.settings.RuntimeProjectAccessDialog.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
