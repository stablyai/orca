import { useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { RuntimeHostAccessForm } from '../../runtime-access/RuntimeHostAccessForm'
import type { RuntimeHostAccessFailure } from '../../runtime-access/RuntimeHostAccessFailureAlert'
import { parseBootstrapPairingLink } from '../../../../../shared/remote-runtime/pairing/bootstrap-pairing-link'

/** Today's pairing (a link from an Orca server or coordinator, an install link included), reachable from Fleet. */
export function FleetPairHostDialog({
  onPaired,
  onClose
}: {
  onPaired: (environmentId: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const environments = useAppStore((state) => state.runtimeEnvironments)
  const [name, setName] = useState('')
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<RuntimeHostAccessFailure | null>(null)

  const submit = async (allowLoopback: boolean): Promise<void> => {
    const pairingCode = link.trim()
    const hostName =
      name.trim() ||
      parseBootstrapPairingLink(pairingCode)?.name ||
      t('fleet.pair.defaultName', 'Coordinator')
    if (!pairingCode) {
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      const api = window.api.runtimeEnvironments
      const result = await api.verifyAndAddFromPairingCode({
        name: hostName,
        pairingCode,
        allowLoopback
      })
      if (!result.ok) {
        setFailure(result)
        return
      }
      useAppStore.getState().setRuntimeEnvironments(await api.list())
      void api.connect({ selector: result.environment.id }).catch(() => undefined)
      onPaired(result.environment.id)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>{t('fleet.pair.title', 'Pair a host')}</DialogTitle>
          <DialogDescription>
            {t(
              'fleet.pair.description',
              'Paste the pairing link of an Orca server or coordinator: from Share this computer, `orca serve`, or a coordinator’s install output.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RuntimeHostAccessForm
          name={name}
          takenNames={environments}
          accessLink={link}
          busy={busy}
          failure={failure}
          onNameChange={setName}
          onAccessLinkChange={setLink}
          onCancel={onClose}
          onSubmit={(allowLoopback) => void submit(allowLoopback)}
        />
      </DialogContent>
    </Dialog>
  )
}
