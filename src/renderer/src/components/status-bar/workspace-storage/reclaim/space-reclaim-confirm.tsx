import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import type { SpaceReclaimCandidate } from '../../../../../../shared/workspace-disk-space/space-reclaim-types'
import {
  spaceReclaimCandidateName,
  spaceReclaimReasonText
} from '../../../../../../shared/workspace-disk-space/space-reclaim-labels'

/** Confirms a host-side removal; folders Orca does not manage need an explicit checkbox first. */
export function SpaceReclaimConfirm({
  candidate,
  hostName,
  onCancel,
  onConfirm
}: {
  candidate: SpaceReclaimCandidate | null
  hostName: string
  onCancel: () => void
  onConfirm: (candidate: SpaceReclaimCandidate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [acknowledged, setAcknowledged] = useState(false)
  const needsAck = candidate?.action === 'remove-unmanaged'
  const isCache = candidate?.action === 'clear-cache'
  return (
    <Dialog
      open={candidate !== null}
      onOpenChange={(open) => {
        if (!open) {
          setAcknowledged(false)
          onCancel()
        }
      }}
    >
      {candidate ? (
        <DialogContent size="confirm" surface="security" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>
              {isCache
                ? t('workspaceSpace.reclaim.confirm.clearTitle', 'Clear {{name}}?', {
                    name: spaceReclaimCandidateName(candidate, t)
                  })
                : t('workspaceSpace.reclaim.confirm.removeTitle', 'Remove {{name}}?', {
                    name: spaceReclaimCandidateName(candidate, t)
                  })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'workspaceSpace.reclaim.confirm.body',
                'This permanently deletes {{size}} on {{host}}: {{path}}. {{reason}}.',
                {
                  size:
                    candidate.sizeBytes === null
                      ? t('workspaceSpace.reclaim.unknownSize', 'an unknown amount')
                      : formatBytes(candidate.sizeBytes),
                  host: hostName,
                  path: candidate.path,
                  reason: spaceReclaimReasonText(candidate, t)
                }
              )}
            </DialogDescription>
          </DialogHeader>
          {needsAck ? (
            <label className="flex items-start gap-2 text-sm text-foreground">
              <Checkbox
                checked={acknowledged}
                onCheckedChange={(value) => setAcknowledged(value === true)}
                className="mt-0.5"
              />
              <span>
                {t(
                  'workspaceSpace.reclaim.confirm.ack',
                  'Orca does not manage this folder. I checked it and want it deleted.'
                )}
              </span>
            </label>
          ) : null}
          <DialogFooter>
            <DialogCancel />
            <DialogClose asChild>
              <Button
                variant="destructive"
                disabled={needsAck && !acknowledged}
                onClick={() => {
                  setAcknowledged(false)
                  onConfirm(candidate)
                }}
              >
                {isCache
                  ? t('workspaceSpace.reclaim.action.clear', 'Clear')
                  : t('workspaceSpace.reclaim.action.remove', 'Remove')}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
