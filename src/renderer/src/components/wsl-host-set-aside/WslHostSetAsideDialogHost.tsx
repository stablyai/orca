import type React from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  closeWslHostSetAsideDialog,
  setAsideLeftoversAndConnect,
  useWslHostSetAsideDialogTarget
} from '@/runtime/hosts/wsl/wsl-host-set-aside'
import { WslHostSetAsideDialog } from './WslHostSetAsideDialog'

/** Root-hosted: the host row, sidebar menu, panes, chats and toasts all open it. */
export function WslHostSetAsideDialogHost(): React.JSX.Element | null {
  const host = useWslHostSetAsideDialogTarget((state) => state.host)
  const [connectingIds, setConnectingIds] = useState<ReadonlySet<string>>(new Set())
  const [refusal, setRefusal] = useState<{ environmentId: string; message: string } | null>(null)
  if (!host) {
    return null
  }
  const { environmentId, distro } = host
  const confirm = async (): Promise<void> => {
    setRefusal(null)
    setConnectingIds((ids) => new Set(ids).add(environmentId))
    const message = await setAsideLeftoversAndConnect(environmentId)
    setConnectingIds((ids) => new Set([...ids].filter((id) => id !== environmentId)))
    const stillOpen =
      useWslHostSetAsideDialogTarget.getState().host?.environmentId === environmentId
    if (message === null) {
      if (stillOpen) {
        closeWslHostSetAsideDialog()
      }
    } else if (stillOpen) {
      setRefusal({ environmentId, message })
    } else {
      toast.error(message)
    }
  }
  return (
    <WslHostSetAsideDialog
      distro={distro}
      connecting={connectingIds.has(environmentId)}
      refusal={refusal?.environmentId === environmentId ? refusal.message : null}
      onOpenChange={(open) => {
        if (!open) {
          setRefusal(null)
          closeWslHostSetAsideDialog()
        }
      }}
      onConfirm={() => void confirm()}
    />
  )
}
