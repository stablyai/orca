import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { Toaster } from '@/components/ui/sonner'
import { useAppStore } from '@/store/index'
import { wslBridgeOfflineMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { showFileLinkOpenFailureToast } from './file-link-open-failure-toast'

const ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\dev'

function OfflineFileToast({ file }: { file: string }): React.JSX.Element {
  useEffect(() => {
    showFileLinkOpenFailureToast(`${ROOT}\\${file}`, {
      verdict: 'unverifiable',
      error: new Error(wslBridgeOfflineMessage('Ubuntu'))
    })
    return () => {
      toast.dismiss()
    }
  }, [file])
  return (
    <>
      <div className="h-[900px]" />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

const offlineFile = (file: string) =>
  defineFixture({
    width: 1280,
    setup: () =>
      useAppStore.setState({
        wslMovedProjects: [
          { kind: 'repo', id: 'web', displayName: 'web', path: `${ROOT}\\web`, distro: 'Ubuntu' }
        ]
      }),
    render: () => <OfflineFileToast file={file} />,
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

export const movedProject = offlineFile('web\\src\\main.ts')
export const unmovedProject = offlineFile('api\\src\\main.ts')
