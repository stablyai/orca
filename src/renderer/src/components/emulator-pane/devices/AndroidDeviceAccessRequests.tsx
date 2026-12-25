import { errorMessage } from '../../../../../shared/errors/error-message'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { androidProjectContext } from '@/lib/simulator/runtime/paired-android-project'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function AndroidDeviceAccessRequests({
  worktreeId,
  hostId
}: {
  worktreeId: string
  hostId: string
}) {
  const environments = useAppStoreKey('runtimeEnvironments')
  const host = environments.find((h) => h.id === hostId)
  const t = useTranslate()
  const pending = useRef(new Set<string>())
  const [requested, setRequested] = useState<string[]>([])
  if (!host) {
    return null
  }
  async function request(id: string) {
    if (pending.current.has(id)) {
      return
    }
    pending.current.add(id)
    try {
      await callRuntimeRpc(
        { kind: 'environment', environmentId: id },
        'emulator.requestProjectAccess',
        androidProjectContext(worktreeId)
      )
      setRequested((current) => [...current, id])
      toast.success(
        t(
          'emulator.project.requestSent',
          'Request sent. The device owner can approve this workspace in Remote Orca servers settings.'
        )
      )
    } catch (error) {
      pending.current.delete(id)
      toast.error(errorMessage(error))
    }
  }
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={requested.includes(host.id)}
      onClick={() => void request(host.id)}
    >
      {requested.includes(host.id)
        ? t('emulator.project.requested', 'Requested from {{host}}', { host: host.name })
        : t('emulator.project.request', 'Request device access from {{host}}', {
            host: host.name
          })}
    </Button>
  )
}
