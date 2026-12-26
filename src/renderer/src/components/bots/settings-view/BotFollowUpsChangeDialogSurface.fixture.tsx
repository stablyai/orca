import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Toaster } from '../../ui/sonner'
import BotFollowUpsChangeDialogSurface from './BotFollowUpsChangeDialogSurface'
import { openBotFollowUpsChangeDialog } from './bot-follow-ups-change-dialog-state'
import { showBotFollowUpsChangeNotice } from './bot-follow-ups-change-notice'

function Notice(): React.JSX.Element {
  useEffect(() => {
    showBotFollowUpsChangeNotice('preview')
    return () => {
      toast.dismiss()
    }
  }, [])
  return (
    <>
      <div className="h-[900px]" />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

export const toastNotice = defineFixture({
  width: 1280,
  render: () => <Notice />,
  interact: async () => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('[data-sonner-toast][data-mounted="true"]')) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const dialog = defineFixture({
  width: 560,
  setup: openBotFollowUpsChangeDialog,
  render: () => (
    <>
      <div className="h-[420px]" />
      <BotFollowUpsChangeDialogSurface />
    </>
  )
})
