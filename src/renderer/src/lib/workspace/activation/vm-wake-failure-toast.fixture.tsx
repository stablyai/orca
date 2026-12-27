import { useEffect } from 'react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import type { EphemeralVmFailure } from '../../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { showVmWakeFailure } from './vm-wake-failure-toast'

const RAW =
  "Error invoking remote method 'ephemeralVm:resumeWorkspace': Error: Cannot find module './wake-result-Ab12Cd34.js'\nRequire stack:\n- /opt/example-app/out/main/startup.js\n- /opt/example-app/out/main/index.js"

function ToastStage({ failure }: { failure: EphemeralVmFailure }): React.JSX.Element {
  useEffect(() => {
    showVmWakeFailure(failure)
    return () => {
      toast.dismiss()
    }
  }, [failure])
  // A transform makes this frame the toaster's fixed-position containing block, like a 600px window.
  return (
    <div className="relative h-[340px] w-[600px] [transform:translateZ(0)]">
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </div>
  )
}

const rawFailure = { error: RAW }
const knownFailure = {
  error: 'Resume exited with code 1.',
  errorCode: 'resumeExited',
  errorParams: { exitCode: 1 }
}

export const raw = defineFixture({ width: 600, render: () => <ToastStage failure={rawFailure} /> })

export const rawOpen = defineFixture({
  width: 600,
  render: () => <ToastStage failure={rawFailure} />,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
})

export const known = defineFixture({
  width: 600,
  render: () => <ToastStage failure={knownFailure} />
})
