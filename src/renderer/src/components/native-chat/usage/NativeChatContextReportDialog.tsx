import { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readNativeChatContextReportRequest,
  type NativeChatContextReportRequest
} from './native-chat-context-report-modal'
import { NativeChatContextReportView } from './NativeChatContextReportView'
import { useNativeChatContextReport } from './use-native-chat-context-report'

/** The context card's "View full report"; each opening mounts a fresh read. */
export default function NativeChatContextReportDialog(): React.JSX.Element | null {
  const modalData = useAppStoreKey('modalData')
  // The opening's chat is fixed; a fresh object per render would restart its read.
  const [request] = useState(() => readNativeChatContextReportRequest(modalData))
  return request ? <ReportDialog request={request} /> : null
}

function ReportDialog({ request }: { request: NativeChatContextReportRequest }): React.JSX.Element {
  const t = useTranslate()
  const { result, retry } = useNativeChatContextReport(request.sessionId, request.target)
  // Why: the slot has no trigger element for the dialog to hand focus back to.
  const [returnFocusTo] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )
  return (
    <Dialog open onOpenChange={(open) => !open && appStoreActions.closeModal()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        surface="panel"
        className="top-[max(2rem,calc(50%-320px))] flex max-h-[min(640px,calc(100vh-4rem))] translate-y-0 flex-col overflow-hidden sm:max-w-[560px]"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returnFocusTo?.isConnected) {
            returnFocusTo.focus({ preventScroll: true })
          }
        }}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3 py-2">
          <DialogTitle size="compact">
            {t('components.native-chat.contextReport.title', 'Context report')}
          </DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-6"
              aria-label={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
            >
              <X className="size-3" />
            </Button>
          </DialogClose>
        </div>
        <div className="scrollbar-sleek min-h-0 overflow-y-auto">
          <NativeChatContextReportView
            result={result}
            usage={request.usage}
            agentLabel={request.agentLabel}
            onRetry={retry}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
