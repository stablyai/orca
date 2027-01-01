import { useState } from 'react'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { RemoteFileBrowser } from '@/components/sidebar/host-path-browser/RemoteFileBrowser'
import type { ServerFolderRequest } from './server-folder-picker'

export default function ServerFolderPickerDialog({
  request
}: {
  request: ServerFolderRequest
}): React.JSX.Element {
  const t = useTranslate()
  const [opener] = useState(currentFocusTarget)
  const cancel = (): void => request.settle(null)
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : cancel())}>
      <DialogContent className="sm:max-w-lg" onCloseAutoFocus={() => returnFocusFromBody(opener)}>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.AddRepoSteps.a93ef169b5', 'Browse host filesystem')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.AddRepoSteps.fe8e629fe3',
              'Navigate to a directory and click Select to choose it.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RemoteFileBrowser
          runtimeEnvironmentId={request.runtimeEnvironmentId}
          initialPath={request.initialPath}
          opensProject={false}
          onSelect={request.settle}
          onCancel={cancel}
        />
      </DialogContent>
    </Dialog>
  )
}
