import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Toaster } from '../../ui/sonner'
import { pausedProcessesNoticeId, showPausedProcessesNotice } from './paused-processes-notice'

const TREE = { id: 'fixture-tree', sessionId: 'fixture', pausedAt: 0, processCount: 2103 }

function Notice({ title }: { title?: string }): React.JSX.Element {
  useEffect(() => {
    showPausedProcessesNotice({ ...TREE, ...(title ? { title } : {}) }, async () => {})
    return () => {
      toast.dismiss(pausedProcessesNoticeId(TREE.id))
    }
  }, [title])
  return (
    <>
      <div className="h-[220px]" />
      <Toaster position="top-left" closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

async function toastMounted(): Promise<void> {
  const deadline = performance.now() + 3000
  while (document.querySelector('[data-sonner-toast]')?.getAttribute('data-mounted') !== 'true') {
    if (performance.now() > deadline) {
      throw new Error('Timed out waiting for the notice')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const named = defineFixture({
  width: 520,
  render: () => <Notice title="Storefront dev server" />,
  interact: toastMounted
})

export const unnamed = defineFixture({
  width: 520,
  render: () => <Notice />,
  interact: toastMounted
})
