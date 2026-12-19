import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { Toaster } from '../ui/sonner'
import { showPerfNotice } from './perf-notice-toast'

function OrcaChatHistoryTip(): React.JSX.Element {
  useEffect(() => {
    showPerfNotice(
      {
        id: 'orca-chat-history',
        previewId: 'preview',
        chats: 1284,
        bytes: 19_327_352_832,
        expiresAt: Number.POSITIVE_INFINITY
      },
      Date.now()
    )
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

function DiskAlmostFullTip(): React.JSX.Element {
  useEffect(() => {
    showPerfNotice({ id: 'disk-almost-full', freeBytes: Math.round(6.2 * 1024 ** 3) }, Date.now())
    return () => {
      toast.dismiss('perf-notice-disk-almost-full')
    }
  }, [])
  return (
    <div className="h-[180px]">
      <Toaster position="top-left" closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </div>
  )
}

function MemoryPressureTip(): React.JSX.Element {
  useEffect(() => {
    showPerfNotice({ id: 'memory-pressure' }, Date.now())
    return () => {
      toast.dismiss('perf-notice-memory-pressure')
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

export const memoryPressure = defineFixture({
  width: 520,
  render: () => <MemoryPressureTip />,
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

export const diskAlmostFull = defineFixture({
  width: 520,
  render: () => <DiskAlmostFullTip />,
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
