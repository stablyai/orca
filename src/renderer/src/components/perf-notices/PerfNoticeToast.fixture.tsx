import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { Toaster } from '../ui/sonner'
import { showPerfNotice } from './perf-notice-toast'

function OrcaChatHistoryTip(): React.JSX.Element {
  useEffect(() => {
    showPerfNotice({ id: 'orca-chat-history', bytes: 24_910_810_317 }, Date.now())
    return () => {
      toast.dismiss('perf-notice-orca-chat-history')
    }
  }, [])
  return (
    <div className="h-[180px]">
      <Toaster position="top-left" closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </div>
  )
}

export const orcaChatHistory = defineFixture({
  width: 520,
  render: () => <OrcaChatHistoryTip />,
  interact: async () => {
    const deadline = performance.now() + 3000
    while (
      document.querySelector('[data-sonner-toast]')?.getAttribute('data-mounted') !== 'true' &&
      performance.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
})
