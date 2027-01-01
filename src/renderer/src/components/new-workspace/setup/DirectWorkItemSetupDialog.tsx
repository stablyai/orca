import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { DirectWorkItemSetupRequest } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import { DirectWorkItemSetupSection } from './DirectWorkItemSetupSection'

export function DirectWorkItemSetupDialog({
  request
}: {
  request: DirectWorkItemSetupRequest
}): React.JSX.Element {
  const t = useTranslate()
  const [inspection, setInspection] = useState(request.inspection)
  const [checking, setChecking] = useState(false)
  const retry = async (): Promise<void> => {
    if (checking || !request.isPending()) {
      return
    }
    setChecking(true)
    const result = await request.inspect()
    if (!request.isPending()) {
      return
    }
    if (result.kind === 'decided') {
      request.choose(result.decision)
      return
    }
    setInspection(result)
    setChecking(false)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          request.cancel()
        }
      }}
    >
      <DialogContent surface="security" scrollable className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t('components.newWorkspace.directSetup.run', 'Run setup')} · {request.repoName}
          </DialogTitle>
        </DialogHeader>
        <DirectWorkItemSetupSection
          inspection={inspection}
          checking={checking}
          onRetry={() => void retry()}
          onChoose={request.choose}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={request.cancel}>
            {t('components.newWorkspace.directSetup.cancel', 'Cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
